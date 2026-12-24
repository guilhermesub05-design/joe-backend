import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  escolherProvedor,
  provedoresDisponiveis,
  chaveDoProvedor,
  montarRequisicao,
  lerResposta,
  limparEsquemaGemini,
  traduzirErroHttp,
  ehErroDeModelo,
  urlDeListarModelos,
  lerListaDeModelos,
  oQueOProvedorDisse,
  ordemDeTentativa,
  valeTentarOutroProvedor,
  type Mensagem,
  type FerramentaParaModelo,
} from "./provedores.ts";

const FERRAMENTAS: FerramentaParaModelo[] = [
  {
    nome: "ler_funil",
    descricao: "Lista os negócios do funil.",
    parametros: {
      type: "object",
      additionalProperties: false,
      properties: { coluna: { type: "string", description: "Nome da coluna." } },
    },
  },
];

const req = (provedor: any, mensagens: Mensagem[]) =>
  montarRequisicao({ provedor, chave: "K", modelo: "M", prompt: "Você é o JOE.", ferramentas: FERRAMENTAS, mensagens });

describe("escolha do provedor", () => {
  test("sem chave nenhuma, não há agente", () => {
    assert.equal(escolherProvedor({}), null);
    assert.deepEqual(provedoresDisponiveis({}), []);
  });

  test("com uma chave só, usa aquela", () => {
    assert.equal(escolherProvedor({ openai: "sk-1" }), "openai");
    assert.equal(escolherProvedor({ gemini: "AIza" }), "gemini");
  });

  test("com várias, respeita a preferência da pessoa", () => {
    const k = { anthropic: "sk-ant", openai: "sk-1", gemini: "AIza" };
    assert.equal(escolherProvedor(k, "gemini"), "gemini");
    assert.equal(escolherProvedor(k, "openai"), "openai");
  });

  test("preferência SEM chave não quebra — cai no disponível", () => {
    // Trocar o provedor nas configurações e esquecer a chave não pode deixar
    // o agente mudo sem explicação.
    assert.equal(escolherProvedor({ openai: "sk-1" }, "claude"), "openai");
  });

  test("chave em branco não conta como chave", () => {
    assert.equal(escolherProvedor({ anthropic: "   ", openai: "sk-1" }), "openai");
  });

  test("chaveDoProvedor devolve a certa", () => {
    const k = { anthropic: "A", openai: "O", gemini: "G" };
    assert.equal(chaveDoProvedor("claude", k), "A");
    assert.equal(chaveDoProvedor("openai", k), "O");
    assert.equal(chaveDoProvedor("gemini", k), "G");
  });
});

describe("a fila de revezamento", () => {
  const TODAS = { anthropic: "a", openai: "o", gemini: "g" };

  test("sem preferência, segue a ordem padrão", () => {
    assert.deepEqual(ordemDeTentativa(TODAS), ["claude", "openai", "gemini"]);
  });

  test("o preferido vai na frente, e os outros continuam na fila", () => {
    assert.deepEqual(ordemDeTentativa(TODAS, "gemini"), ["gemini", "claude", "openai"]);
    assert.deepEqual(ordemDeTentativa(TODAS, "openai"), ["openai", "claude", "gemini"]);
  });

  test("ninguém aparece duas vezes na fila", () => {
    const f = ordemDeTentativa(TODAS, "claude");
    assert.equal(new Set(f).size, f.length);
  });

  test("só entra na fila quem tem chave", () => {
    assert.deepEqual(ordemDeTentativa({ gemini: "g" }, "claude"), ["gemini"]);
    assert.deepEqual(ordemDeTentativa({}), []);
  });

  test("REGRA: revezar só quando o problema é da conta ou do serviço", () => {
    for (const s of [401, 403, 429, 404, 500, 503, 529]) {
      assert.equal(valeTentarOutroProvedor(s), true, `deveria revezar no ${s}`);
    }
  });

  test("400 NÃO reveza — é defeito nosso, e revezar o esconderia", () => {
    // Esquema de ferramenta malformado dá 400 nos três. Tentar os três seria
    // gastar em três contas para receber o mesmo erro e não descobrir a causa.
    assert.equal(valeTentarOutroProvedor(400), false);
    assert.equal(valeTentarOutroProvedor(422), false);
  });
});

describe("ida — as ferramentas chegam no formato de cada um", () => {
  test("Claude: input_schema e chave no cabeçalho", () => {
    const r = req("claude", [{ role: "user", content: "oi" }]);
    assert.match(r.url, /\/v1\/messages$/);
    assert.equal(r.headers["x-api-key"], "K");
    // Sem o cabeçalho de versão a Anthropic recusa a requisição inteira. É um
    // valor que ninguém lembra de conferir e cuja falta derruba o Agente todo.
    assert.equal(r.headers["anthropic-version"], "2023-06-01");
    assert.equal((r.body as any).tools[0].input_schema.type, "object");
    assert.equal((r.body as any).system, "Você é o JOE.");
  });

  test("OpenAI: function wrapper, prompt como mensagem de sistema", () => {
    const r = req("openai", [{ role: "user", content: "oi" }]);
    assert.match(r.url, /chat\/completions$/);
    assert.equal(r.headers.Authorization, "Bearer K");
    assert.equal((r.body as any).tools[0].function.name, "ler_funil");
    assert.deepEqual((r.body as any).messages[0], { role: "system", content: "Você é o JOE." });
  });

  test("Gemini: functionDeclarations e chave na URL", () => {
    const r = req("gemini", [{ role: "user", content: "oi" }]);
    assert.match(r.url, /:generateContent\?key=K$/);
    assert.equal((r.body as any).tools[0].functionDeclarations[0].name, "ler_funil");
    assert.equal((r.body as any).contents[0].parts[0].text, "oi");
  });

  test("Gemini: o esquema é limpo do que ele recusa", () => {
    const limpo = limparEsquemaGemini(FERRAMENTAS[0].parametros);
    assert.equal("additionalProperties" in limpo, false, "additionalProperties derruba a chamada com 400");
    assert.equal(limpo.type, "OBJECT", "o Gemini quer o tipo em maiúsculas");
    assert.equal((limpo as any).properties.coluna.type, "STRING");
    assert.equal((limpo as any).properties.coluna.description, "Nome da coluna.");
  });

  test("Gemini: a limpeza desce nos aninhados", () => {
    const limpo = limparEsquemaGemini({
      type: "object",
      $schema: "http://x",
      properties: { lista: { type: "array", items: { type: "string", additionalProperties: true } } },
    });
    assert.equal("$schema" in limpo, false);
    assert.equal((limpo as any).properties.lista.items.type, "STRING");
    assert.equal("additionalProperties" in (limpo as any).properties.lista.items, false);
  });
});

describe("ida — a conversa inteira sobrevive à tradução", () => {
  // Uma volta completa: usuário pergunta, modelo chama ferramenta, resultado volta.
  const conversa: Mensagem[] = [
    { role: "user", content: "quais negócios estão parados?" },
    { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "ler_funil", input: { coluna: "Negociação" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: '{"total":3}' }] },
  ];

  test("OpenAI: argumentos viram STRING de JSON e o resultado vira papel tool", () => {
    const m = (req("openai", conversa).body as any).messages;
    const assistente = m.find((x: any) => x.role === "assistant");
    assert.equal(typeof assistente.tool_calls[0].function.arguments, "string",
      "objeto em vez de string devolve 400 na OpenAI");
    assert.deepEqual(JSON.parse(assistente.tool_calls[0].function.arguments), { coluna: "Negociação" });
    const resultado = m.find((x: any) => x.role === "tool");
    assert.equal(resultado.tool_call_id, "t1");
    assert.equal(resultado.content, '{"total":3}');
  });

  test("Gemini: functionCall e functionResponse, pareados pelo nome", () => {
    const c = (req("gemini", conversa).body as any).contents;
    assert.equal(c[1].role, "model");
    assert.equal(c[1].parts[0].functionCall.name, "ler_funil");
    assert.deepEqual(c[1].parts[0].functionCall.args, { coluna: "Negociação" });
    assert.equal(c[2].parts[0].functionResponse.name, "ler_funil",
      "o Gemini casa pelo nome, não por id — daí o id carregar o nome");
    assert.deepEqual(c[2].parts[0].functionResponse.response.resultado, { total: 3 });
  });

  test("Claude: passa direto, é o formato interno", () => {
    assert.deepEqual((req("claude", conversa).body as any).messages, conversa);
  });
});

describe("volta — as três respostas viram o mesmo formato interno", () => {
  test("Claude", () => {
    const r = lerResposta("claude", {
      content: [{ type: "text", text: "Vou olhar." }, { type: "tool_use", id: "t1", name: "ler_funil", input: {} }],
      stop_reason: "tool_use",
    });
    assert.equal(r.parouPorFerramenta, true);
    assert.equal(r.blocos.length, 2);
  });

  test("OpenAI", () => {
    const r = lerResposta("openai", {
      choices: [{ message: { content: "Vou olhar.", tool_calls: [
        { id: "call_1", type: "function", function: { name: "ler_funil", arguments: '{"coluna":"Ganho"}' } },
      ] } }],
    });
    assert.equal(r.parouPorFerramenta, true);
    assert.deepEqual(r.blocos[0], { type: "text", text: "Vou olhar." });
    assert.deepEqual(r.blocos[1], { type: "tool_use", id: "call_1", name: "ler_funil", input: { coluna: "Ganho" } });
  });

  test("OpenAI: argumento vazio ou torto NÃO derruba o agente", () => {
    // Ferramenta sem parâmetro costuma vir com arguments "" — um JSON.parse
    // solto aqui mata a conversa inteira.
    for (const args of ["", "{}", "não é json"]) {
      const r = lerResposta("openai", {
        choices: [{ message: { tool_calls: [{ id: "c", function: { name: "ler_funil", arguments: args } }] } }],
      });
      assert.equal(r.blocos[0].type, "tool_use", `quebrou com ${JSON.stringify(args)}`);
    }
  });

  test("Gemini", () => {
    const r = lerResposta("gemini", {
      candidates: [{ content: { parts: [
        { text: "Vou olhar." },
        { functionCall: { name: "ler_funil", args: { coluna: "Ganho" } } },
      ] } }],
    });
    assert.equal(r.parouPorFerramenta, true);
    assert.equal(r.blocos[1].type, "tool_use");
    assert.equal((r.blocos[1] as any).name, "ler_funil");
    assert.match((r.blocos[1] as any).id, /ler_funil$/, "o id precisa carregar o nome para o pareamento voltar");
  });

  test("resposta só de texto: nenhum dos três diz que parou por ferramenta", () => {
    assert.equal(lerResposta("claude", { content: [{ type: "text", text: "Pronto." }], stop_reason: "end_turn" }).parouPorFerramenta, false);
    assert.equal(lerResposta("openai", { choices: [{ message: { content: "Pronto." } }] }).parouPorFerramenta, false);
    assert.equal(lerResposta("gemini", { candidates: [{ content: { parts: [{ text: "Pronto." }] } }] }).parouPorFerramenta, false);
  });

  test("resposta vazia ou estranha não explode em nenhum dos três", () => {
    for (const p of ["claude", "openai", "gemini"] as const) {
      for (const lixo of [null, undefined, {}, { content: null }, { choices: [] }, { candidates: [{}] }]) {
        const r = lerResposta(p, lixo);
        assert.deepEqual(r.blocos, [], `${p} com ${JSON.stringify(lixo)}`);
        assert.equal(r.parouPorFerramenta, false);
      }
    }
  });
});

describe("erros traduzidos para quem está vendendo", () => {
  test("401 vira 'chave recusada', com o nome do provedor", () => {
    assert.match(traduzirErroHttp("openai", 401, ""), /OpenAI/);
    assert.match(traduzirErroHttp("openai", 401, ""), /recusada/i);
    assert.match(traduzirErroHttp("gemini", 403, ""), /Gemini/);
  });

  test("429 distingue sem crédito de rápido demais", () => {
    assert.match(traduzirErroHttp("claude", 429, "insufficient_quota"), /sem crédito|cota/i);
    assert.match(traduzirErroHttp("claude", 429, "rate limit"), /Espere alguns segundos/i);
  });

  test("o erro NOMEIA o modelo e o endereço que tentou", () => {
    // Sem isso a mensagem é verdadeira e inútil: "não reconheceu o modelo
    // configurado" não diz qual modelo nem para onde a requisição foi — e a
    // diferença entre "esse nome não existe" e "falei com o servidor errado"
    // fica invisível. Custou duas rodadas de depuração para descobrir.
    const t = traduzirErroHttp("gemini", 400, '{"error":"model not found"}', {
      modelo: "gemini-3.6-flash", endereco: "https://generativelanguage.googleapis.com",
    });
    assert.match(t, /gemini-3\.6-flash/, "tem que dizer QUAL modelo");
    assert.match(t, /generativelanguage\.googleapis\.com/, "e para ONDE foi");
    assert.match(t, /AGENTE_MODELO_GEMINI/, "e o que ajustar");
  });

  test("sem contexto, continua dando a mensagem antiga em vez de frase quebrada", () => {
    // Chamadas antigas não passam contexto. Elas não podem virar "recusou o "
    // com um espaço solto no fim.
    const t = traduzirErroHttp("gemini", 400, "model is invalid");
    assert.equal(/ o \.|o $|"" /.test(t), false, t);
    assert.match(t, /modelo configurado/);
  });

  test("404 distingue endereço errado de modelo inexistente", () => {
    const t = traduzirErroHttp("openai", 404, "", { modelo: "gpt-9", endereco: "https://api.openai.com" });
    assert.match(t, /gpt-9/);
    assert.match(t, /endereço estiver certo/i, "as duas causas são indistinguíveis sem isso");
  });

  test("com a lista, o erro diz o que USAR no lugar", () => {
    // "Ajuste a variável para um modelo que a chave enxergue" deixa a pessoa
    // exatamente onde ela estava. Com os nomes, ela resolve em dez segundos.
    const t = traduzirErroHttp("gemini", 400, "model not found", {
      modelo: "gemini-3.6-flash", endereco: "https://x",
      disponiveis: ["gemini-a", "gemini-b", "gemini-c"],
    });
    assert.match(t, /Essa chave enxerga/);
    assert.match(t, /gemini-c, gemini-b, gemini-a/, "de trás para frente — ver sugestao()");
  });

  test("sugere os modelos novos, não os velhos", () => {
    // O defeito que este teste tranca: a lista chega de A a Z e um slice dos
    // seis primeiros sugeriria as versões 1.0 e 1.5 a quem acabou de tomar um
    // erro de modelo. O nome carrega a versão, então a leitura é invertida.
    const daGoogle = lerListaDeModelos({
      models: [
        "models/gemini-1.0-pro", "models/gemini-1.5-flash", "models/gemini-1.5-pro",
        "models/gemini-1.5-pro-002", "models/gemini-2.0-flash", "models/gemini-2.5-flash",
        "models/gemini-2.5-pro", "models/embedding-001",
      ].map((name) => ({ name })),
    });
    const t = traduzirErroHttp("gemini", 400, "models/x is not found for API version v1beta, or is not supported for generateContent", { modelo: "x", disponiveis: daGoogle });
    assert.match(t, /gemini-2\.5-pro/, "o modelo que a pessoa deveria usar tem que aparecer");
    assert.equal(/gemini-1\.0-pro/.test(t), false, "e o mais velho de todos, não");
    assert.match(t, /e mais 2/, "com os oito da conta, sobram dois fora da amostra");
  });

  test("lista longa não vira despejo na caixa de erro", () => {
    const muitos = Array.from({ length: 40 }, (_, i) => `m${i}`);
    const t = traduzirErroHttp("openai", 400, "The model `x` does not exist or you do not have access to it.", { modelo: "x", disponiveis: muitos });
    assert.ok(t.length < 320, `mensagem com ${t.length} caracteres`);
    assert.match(t, /e mais 34/, "e avisa que há mais");
  });

  test("sem lista, a mensagem continua inteira (a listagem pode falhar)", () => {
    const t = traduzirErroHttp("gemini", 400, "models/x is not found for API version v1beta, or is not supported for generateContent", { modelo: "x", endereco: "https://y", disponiveis: [] });
    assert.match(t, /AGENTE_MODELO_GEMINI/);
    assert.equal(/Essa chave enxerga/.test(t), false);
  });

  test("ehErroDeModelo só dispara quando o assunto é modelo", () => {
    assert.equal(ehErroDeModelo(400, "invalid model name"), true);
    assert.equal(ehErroDeModelo(404, "model not found"), true);
    assert.equal(ehErroDeModelo(401, "invalid api key"), false, "chave errada não é assunto de modelo");
    assert.equal(ehErroDeModelo(429, "quota"), false, "cota estourada não se resolve trocando de modelo");
    assert.equal(ehErroDeModelo(500, "model"), false, "servidor instável não vira caça ao modelo");
    // Nem todo 400 é sobre modelo. Um "messages: field required" é erro meu, e
    // sair perguntando a lista de modelos gasta uma requisição para devolver
    // uma sugestão que não tem nada a ver com o que quebrou.
    assert.equal(ehErroDeModelo(400, "messages: field required"), false);
    assert.equal(ehErroDeModelo(404, "the requested URL was not found"), false, "endereço errado não se conserta trocando de modelo");
    // O CASO QUE CAUSOU TUDO. A frase do Gemini 3 para assinatura ausente
    // contém "model" ("degraded model performance"), e a regra antiga — que
    // era só /model/i — a lia como "modelo recusado". Semanas olhando para o
    // nome do modelo, que estava certo.
    const assinatura = "Function call is missing a thought_signature in functionCall parts. "
      + "This is required for tools to work correctly, and missing thought_signature may lead to degraded model performance.";
    assert.equal(ehErroDeModelo(400, assinatura), false, "erro de assinatura NÃO é erro de modelo");
    assert.equal(ehErroDeModelo(400, "Function call `ler_funil` in the 2. content block is missing a `thought_signature`"), false);
    // E um 400 de esquema que por acaso menciona o papel "model" também não.
    assert.equal(ehErroDeModelo(400, "Invalid value at 'contents[1]' (role model): Invalid JSON payload"), false);
    // As frases verdadeiras dos três provedores continuam pegando.
    assert.equal(ehErroDeModelo(404, "models/gemini-9 is not found for API version v1beta, or is not supported for generateContent"), true);
    // Nome com PONTO de versão — a primeira versão da regra parava no "3." e
    // perdia justamente a frase verdadeira do Google.
    assert.equal(ehErroDeModelo(404, "models/gemini-3.6-flash is not found for API version v1beta, or is not supported for generateContent"), true);
    assert.equal(ehErroDeModelo(400, "The model `gpt-4.1-mini` does not exist or you do not have access to it."), true);
    assert.equal(ehErroDeModelo(404, "The model `gpt-9` does not exist or you do not have access to it."), true);
    assert.equal(ehErroDeModelo(404, '{"type":"error","error":{"type":"not_found_error","message":"model: claude-9"}}'), true);
  });

  test("lerListaDeModelos entende as três respostas", () => {
    // Gemini devolve {models:[{name:"models/x"}]}; OpenAI e Anthropic,
    // {data:[{id:"x"}]}. O prefixo "models/" sai porque não é o que se escreve
    // na variável de ambiente.
    assert.deepEqual(lerListaDeModelos({ models: [{ name: "models/b" }, { name: "models/a" }] }), ["a", "b"]);
    assert.deepEqual(lerListaDeModelos({ data: [{ id: "gpt-4o" }] }), ["gpt-4o"]);
  });

  test("resposta estranha na listagem não derruba nada", () => {
    // Isto roda quando algo JÁ falhou. Uma exceção aqui trocaria um erro
    // explicativo por um erro genérico, no pior momento possível.
    for (const lixo of [null, undefined, {}, { models: null }, { data: "x" }, { models: [{}, { name: "" }] }]) {
      assert.deepEqual(lerListaDeModelos(lixo), [], JSON.stringify(lixo));
    }
  });

  test("a URL de listagem leva a credencial do jeito de cada um", () => {
    assert.match(urlDeListarModelos("gemini", "K").url, /\/models\?key=K$/);
    assert.equal(urlDeListarModelos("openai", "K").headers.Authorization, "Bearer K");
    assert.equal(urlDeListarModelos("claude", "K").headers["x-api-key"], "K");
    // A Anthropic recusa requisição sem o cabeçalho de versão. Sem ele a
    // listagem dá 400 e a mensagem de erro perde justamente a parte útil.
    assert.equal(urlDeListarModelos("claude", "K").headers["anthropic-version"], "2023-06-01");
    // A chave do Gemini vai na URL porque é assim que a API dele funciona — mas
    // essa URL nunca entra em log (ver listarModelos em agente.ts).
  });

  test("nunca devolve o corpo cru da API na cara do usuário", () => {
    const t = traduzirErroHttp("openai", 500, '{"error":{"message":"internal server blah stack trace"}}');
    assert.equal(/stack trace/.test(t), false);
    assert.match(t, /instável/i);
  });
});

// ── O orçamento de tokens e a resposta vazia ───────────────────────────────
//
// Estes testes existem por causa de um defeito que custou dias e não deixava
// rastro nenhum. O Agente pedia maxOutputTokens: 2048. Nos modelos Gemini 3 o
// raciocínio do modelo sai DESSE MESMO orçamento, e nos `flash` o raciocínio
// não pode ser desligado — só reduzido. Resultado: o modelo gastava os 2048
// pensando e devolvia HTTP 200, finishReason MAX_TOKENS e NENHUM texto.
//
// Não havia erro. Não havia log. O JOE AI só ficava mudo.

describe("orçamento de tokens", () => {
  test("o padrão dá espaço para o modelo pensar E responder", () => {
    // 2048 era o valor antigo e é justamente o que não cabe. O resto do app
    // (lib/gemini.ts) sempre usou 8192 e 32768 e nunca quebrou — era só o
    // Agente que estava apertado.
    const r = req("gemini", [{ role: "user", content: "oi" }]);
    const max = (r.body as any).generationConfig.maxOutputTokens;
    assert.ok(max >= 8192, `o padrão voltou para ${max} — o modelo gasta isso só pensando`);
  });

  test("o mesmo orçamento vale nos três provedores", () => {
    // Se um deles ficar para trás, o revezamento entre provedores passa a
    // mudar o tamanho da resposta sem ninguém pedir.
    const g = (p: any) => (req(p, [{ role: "user", content: "oi" }]).body as any);
    assert.equal(g("claude").max_tokens, g("gemini").generationConfig.maxOutputTokens);
    assert.equal(g("openai").max_tokens, g("gemini").generationConfig.maxOutputTokens);
  });

  test("dá para apertar ou afrouxar sem tocar no código", () => {
    const r = montarRequisicao({ provedor: "gemini", chave: "K", modelo: "M", prompt: "p",
      ferramentas: [], mensagens: [{ role: "user", content: "oi" }], maxTokens: 30000 });
    assert.equal((r.body as any).generationConfig.maxOutputTokens, 30000);
  });
});

describe("motivo de parada: o que faltava para a falha ter nome", () => {
  test("Gemini: MAX_TOKENS sem texto nenhum", () => {
    // A resposta EXATA que o Google devolve quando o raciocínio come o
    // orçamento. Antes, isto virava sucesso com texto vazio.
    const l = lerResposta("gemini", {
      candidates: [{ content: { parts: [] }, finishReason: "MAX_TOKENS" }],
      usageMetadata: { thoughtsTokenCount: 2048, candidatesTokenCount: 0 },
    });
    assert.deepEqual(l.blocos, [], "não veio conteúdo nenhum");
    assert.equal(l.motivoDeParada, "MAX_TOKENS", "e o motivo tem que sobreviver até quem decide");
  });

  test("Gemini: candidato sem parts nenhum", () => {
    const l = lerResposta("gemini", { candidates: [{ finishReason: "SAFETY" }] });
    assert.deepEqual(l.blocos, []);
    assert.equal(l.motivoDeParada, "SAFETY");
  });

  test("Claude e OpenAI também entregam o motivo", () => {
    assert.equal(lerResposta("claude", { content: [], stop_reason: "max_tokens" }).motivoDeParada, "max_tokens");
    assert.equal(lerResposta("openai", { choices: [{ message: {}, finish_reason: "length" }] }).motivoDeParada, "length");
  });

  test("resposta normal continua normal", () => {
    const l = lerResposta("gemini", {
      candidates: [{ content: { parts: [{ text: "olá" }] }, finishReason: "STOP" }],
    });
    assert.equal(l.blocos.length, 1);
    assert.equal(l.motivoDeParada, "STOP");
  });

  test("sem motivo declarado não inventa um", () => {
    // `undefined` é informação: quer dizer que o provedor não disse. Virar
    // "STOP" por conta própria esconderia uma resposta vazia inexplicada.
    assert.equal(lerResposta("gemini", { candidates: [{ content: { parts: [] } }] }).motivoDeParada, undefined);
  });
});

// ── A lista de modelos e a fala do provedor ────────────────────────────────
//
// Dois defeitos meus que só apareceram na tela do usuário, depois de semanas.

describe("a lista sugerida tem que servir para conversar", () => {
  test("modelo de vídeo, imagem e música não entra na lista", () => {
    // Isto foi ao ar: a tela sugeriu que o AGENTE_MODELO_GEMINI apontasse para
    // veo (vídeo), lyria (música) e nano-banana (imagem). A conta do Google
    // enxerga tudo isso; conversar, só alguns.
    const lista = lerListaDeModelos({
      models: [
        { name: "models/veo-3.1-generate-preview", supportedGenerationMethods: ["predictLongRunning"] },
        { name: "models/lyria-3.5", supportedGenerationMethods: ["predict"] },
        { name: "models/nano-banana-pro-preview", supportedGenerationMethods: ["predict"] },
        { name: "models/gemini-3.6-flash", supportedGenerationMethods: ["generateContent", "countTokens"] },
        { name: "models/gemini-embedding-001", supportedGenerationMethods: ["embedContent"] },
      ],
    });
    assert.deepEqual(lista, ["gemini-3.6-flash"]);
  });

  test("quem não declara os métodos continua entrando", () => {
    // OpenAI e Anthropic não mandam esse campo. Filtrar por ausência deixaria
    // a lista vazia justamente nos dois provedores que ela ajudaria.
    assert.deepEqual(lerListaDeModelos({ data: [{ id: "gpt-4o" }, { id: "gpt-5" }] }), ["gpt-4o", "gpt-5"]);
  });
});

describe("a sugestão escolhe parentes do modelo recusado", () => {
  const DISPONIVEIS = [
    "gemini-2.5-flash", "gemini-3.5-flash", "gemini-3.6-flash", "gemini-3.8-flash",
    "lyria-3.5", "nano-banana-pro-preview", "veo-3.1-generate-preview",
  ];

  test("com um gemini recusado, sugere gemini — não veo nem lyria", () => {
    const t = traduzirErroHttp("gemini", 400, "model not found", {
      modelo: "gemini-9.9-flash", endereco: "https://x", disponiveis: DISPONIVEIS,
    });
    const lista = /enxerga: (.+?)(?:\. |$)/.exec(t)![1]!;
    assert.equal(lista.split(", ")[0]!.startsWith("gemini-"), true, `veio "${lista}"`);
    assert.match(lista, /gemini-3\.8-flash/, "e o mais novo da família na frente");
    assert.equal(/^veo|^lyria/.test(lista), false);
  });

  test("dentro da família, o mais novo primeiro", () => {
    const t = traduzirErroHttp("gemini", 400, "models/x is not found for API version v1beta, or is not supported for generateContent", {
      modelo: "gemini-9.9-flash", disponiveis: ["gemini-1.0-pro", "gemini-2.5-flash", "gemini-3.8-flash"],
    });
    assert.match(t, /gemini-3\.8-flash, gemini-2\.5-flash, gemini-1\.0-pro/);
  });

  test("sem parente nenhum, ainda mostra o que existe", () => {
    const t = traduzirErroHttp("openai", 400, "The model `x` does not exist or you do not have access to it.", { modelo: "gpt-9", disponiveis: ["o3-mini", "o1"] });
    assert.match(t, /enxerga: o1, o3-mini/, "sem família em comum, mostra o que existe");
  });
});

describe("a fala do provedor volta para a tela", () => {
  test("um 400 que NÃO fala de modelo também traz a frase — foi o que me enganou", () => {
    // Este caso escapava: o corpo não contém a palavra "model", então o ramo
    // do modelo não pegava e a mensagem virava "tente de novo em instantes".
    // Conselho errado: tentar de novo não conserta esquema malformado.
    const t = traduzirErroHttp("gemini", 400, JSON.stringify({
      error: { message: "Invalid JSON payload received. Unknown name \"foo\" at 'tools[0].function_declarations[0]'" },
    }), { modelo: "gemini-3.6-flash", endereco: "https://x" });
    assert.equal(/Tente de novo/.test(t), false, "não pode mandar tentar de novo para defeito nosso");
    assert.match(t, /function_declarations/, "o campo culpado tem que chegar até a tela");
  });

  test("num 400 sobre o modelo, a frase do Google vem junto da sugestão", () => {
    // Minha tradução errou o diagnóstico três vezes seguidas. Quem sabia a
    // verdade era o provedor, e a gente jogava a fala dele fora.
    const t = traduzirErroHttp("gemini", 400, JSON.stringify({
      error: { message: "model gemini-3.6-flash is not found for API version v1beta" },
    }), { modelo: "gemini-3.6-flash", endereco: "https://x", disponiveis: ["gemini-3.8-flash"] });
    assert.match(t, /A Gemini \(Google\) respondeu:/);
    assert.match(t, /not found for API version/, "a explicação do Google chega inteira");
    assert.match(t, /gemini-3\.8-flash/, "e a sugestão continua lá");
  });

  test("corpo que não é JSON entra como veio", () => {
    assert.match(oQueOProvedorDisse("erro cru sem json"), /erro cru sem json/);
  });

  test("corpo vazio não vira frase vazia com aspas", () => {
    assert.equal(oQueOProvedorDisse(""), "");
    assert.equal(oQueOProvedorDisse("   "), "");
    assert.equal(oQueOProvedorDisse(JSON.stringify({ error: { message: "" } })), "");
  });

  test("frase gigante é cortada — cabe numa caixa, não num terminal", () => {
    const t = oQueOProvedorDisse(JSON.stringify({ error: { message: "x".repeat(2000) } }));
    assert.ok(t.length < 300, `saiu com ${t.length} caracteres`);
    assert.match(t, /…"$/);
  });

  test("quebra de linha não estoura o balão da mensagem", () => {
    const t = oQueOProvedorDisse("linha1\n\nlinha2\t\tfim");
    assert.equal(/\n|\t/.test(t), false);
    assert.match(t, /linha1 linha2 fim/);
  });

  test("500 continua escondendo o corpo — ali é rastro de pilha deles", () => {
    const t = traduzirErroHttp("openai", 500, '{"error":{"message":"internal blah stack trace"}}');
    assert.equal(/stack trace/.test(t), false);
    assert.match(t, /instável/i);
  });
});

// ── Assinatura de raciocínio do Gemini 3 ───────────────────────────────────
//
// O DEFEITO QUE DEIXOU O JOE AI QUEBRADO. Nos modelos Gemini 3, a parte da
// resposta que pede uma ferramenta vem com uma `thoughtSignature`, e a
// primeira chamada de ferramenta de cada passo do turno atual TEM que voltar
// com ela na volta seguinte. O Agente reconstruía a chamada sem a assinatura,
// o Google respondia 400 — "missing a thought_signature ... degraded model
// performance" — e a palavra "model" fazia a tela dizer "recusou o modelo
// gemini-3.6-flash". O modelo estava certo o tempo todo.
// https://ai.google.dev/gemini-api/docs/generate-content/thought-signatures

describe("assinatura de raciocínio do Gemini 3", () => {
  const RESPOSTA_COM_CHAMADA = {
    candidates: [{ content: { role: "model", parts: [
      { functionCall: { name: "ler_funil", args: { coluna: "Negociação" } }, thoughtSignature: "SIG-REAL-1" },
      { functionCall: { name: "ler_lead", args: { lead_id: 7 } } },
    ] }, finishReason: "STOP" }],
  };

  test("a assinatura da resposta gruda no bloco da chamada que a trouxe", () => {
    const l = lerResposta("gemini", RESPOSTA_COM_CHAMADA);
    const [a, b] = l.blocos as any[];
    assert.equal(a.assinatura, "SIG-REAL-1");
    assert.equal(b.assinatura, undefined, "a paralela não tinha assinatura e não ganha a da vizinha");
  });

  test("na volta seguinte, a assinatura vai de volta — idêntica, irmã da functionCall", () => {
    const l = lerResposta("gemini", RESPOSTA_COM_CHAMADA);
    const r = montarRequisicao({
      provedor: "gemini", chave: "K", modelo: "gemini-3.6-flash", prompt: "p", ferramentas: FERRAMENTAS,
      mensagens: [
        { role: "user", content: "Daily Briefing" },
        { role: "assistant", content: l.blocos },
        { role: "user", content: [
          { type: "tool_result", tool_use_id: (l.blocos[0] as any).id, content: "{}" },
          { type: "tool_result", tool_use_id: (l.blocos[1] as any).id, content: "{}" },
        ] },
      ],
    });
    const modelo = (r.body as any).contents[1];
    assert.equal(modelo.role, "model");
    assert.equal(modelo.parts[0].thoughtSignature, "SIG-REAL-1", "a mesma que o Google emitiu");
    assert.ok(modelo.parts[0].functionCall, "na MESMA parte da chamada");
    assert.equal(modelo.parts[1].thoughtSignature, undefined,
      "a paralela segue sem — nem a substituta: a regra do Google é assinatura só na primeira");
  });

  test("chamada sem assinatura (veio do Claude): a substituta documentada entra na primeira", () => {
    const r = montarRequisicao({
      provedor: "gemini", chave: "K", modelo: "M", prompt: "p", ferramentas: FERRAMENTAS,
      mensagens: [
        { role: "user", content: "oi" },
        { role: "assistant", content: [
          { type: "tool_use", id: "toolu_01", name: "ler_funil", input: {} },
          { type: "tool_use", id: "toolu_02", name: "ler_lead", input: {} },
        ] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_01", content: "{}" }] },
      ],
    });
    const modelo = (r.body as any).contents[1];
    assert.equal(modelo.parts[0].thoughtSignature, "skip_thought_signature_validator");
    assert.equal(modelo.parts[1].thoughtSignature, undefined);
  });

  test("cada passo do modelo tem a sua primeira chamada", () => {
    // Dois passos de ferramenta no mesmo turno: a substituta vale para a
    // primeira de CADA passo, não só para a primeira da conversa inteira.
    const r = montarRequisicao({
      provedor: "gemini", chave: "K", modelo: "M", prompt: "p", ferramentas: FERRAMENTAS,
      mensagens: [
        { role: "user", content: "oi" },
        { role: "assistant", content: [{ type: "tool_use", id: "a", name: "ler_funil", input: {} }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "{}" }] },
        { role: "assistant", content: [{ type: "tool_use", id: "b", name: "ler_lead", input: {} }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "b", content: "{}" }] },
      ],
    });
    const passos = (r.body as any).contents.filter((c: any) => c.role === "model");
    assert.equal(passos[0].parts[0].thoughtSignature, "skip_thought_signature_validator");
    assert.equal(passos[1].parts[0].thoughtSignature, "skip_thought_signature_validator");
  });

  test("o Claude nunca recebe o campo — a Anthropic recusa campo desconhecido", () => {
    const l = lerResposta("gemini", RESPOSTA_COM_CHAMADA);
    const r = montarRequisicao({
      provedor: "claude", chave: "K", modelo: "M", prompt: "p", ferramentas: FERRAMENTAS,
      mensagens: [{ role: "user", content: "oi" }, { role: "assistant", content: l.blocos }],
    });
    const json = JSON.stringify(r.body);
    assert.equal(json.includes("assinatura"), false);
    assert.equal(json.includes("SIG-REAL-1"), false);
  });

  test("a assinatura sobrevive à viagem pelo navegador", () => {
    // O histórico vai para o cliente e volta. JSON ida e volta não pode perdê-la.
    const l = lerResposta("gemini", RESPOSTA_COM_CHAMADA);
    const volta = JSON.parse(JSON.stringify(l.blocos));
    assert.equal(volta[0].assinatura, "SIG-REAL-1");
  });

  test("se um dia faltar de novo, a tela diz o que é — nunca mais 'recusou o modelo'", () => {
    const frase = "Function call is missing a thought_signature in functionCall parts. This is required for tools "
      + "to work correctly, and missing thought_signature may lead to degraded model performance.";
    const t = traduzirErroHttp("gemini", 400, JSON.stringify({ error: { message: frase } }),
      { modelo: "gemini-3.6-flash", endereco: "https://generativelanguage.googleapis.com" });
    assert.equal(/recusou o modelo/.test(t), false);
    assert.match(t, /assinatura de raciocínio/);
    assert.match(t, /não da sua chave nem do modelo/);
  });
});

// melhorias-73: o JOE AI mais rápido no Gemini 3+ e a volta de fechar (sem ferramentas).
describe("raciocínio do Gemini e a volta de fechar", async () => {
  const { nivelDeRaciocinioGemini } = await import("./provedores.ts");
  const ferramentas = [{ nome: "buscar_leads", descricao: "Busca", parametros: { type: "object", properties: {} } }];
  const mensagens = [{ role: "user" as const, content: "oi" }];
  test("Gemini 3 e 4 vão com thinkingLevel low (ou o da variável); o 2.5 e os outros, sem", () => {
    assert.equal(nivelDeRaciocinioGemini("gemini-3.6-flash", undefined), "low");
    assert.equal(nivelDeRaciocinioGemini("gemini-3-flash-preview", ""), "low");
    assert.equal(nivelDeRaciocinioGemini("models/gemini-4-argon", "MEDIUM"), "medium");
    assert.equal(nivelDeRaciocinioGemini("gemini-3.8-flash", "turbo"), "low");
    assert.equal(nivelDeRaciocinioGemini("gemini-2.5-flash", "low"), null);
    assert.equal(nivelDeRaciocinioGemini("gemini-30-algo", undefined), "low");
    assert.equal(nivelDeRaciocinioGemini("gpt-4o", undefined), null);
    const r = montarRequisicao({ provedor: "gemini", chave: "K", modelo: "gemini-3.6-flash", prompt: "p", ferramentas, mensagens });
    const g = (r.body as { generationConfig: { maxOutputTokens: number; thinkingConfig?: { thinkingLevel: string } } }).generationConfig;
    assert.equal(g.thinkingConfig?.thinkingLevel, "low");
    assert.equal(g.maxOutputTokens, 8192);
    assert.equal((r.body as Record<string, unknown>).toolConfig, undefined);
    const v25 = montarRequisicao({ provedor: "gemini", chave: "K", modelo: "gemini-2.5-flash", prompt: "p", ferramentas, mensagens });
    assert.deepEqual((v25.body as { generationConfig: unknown }).generationConfig, { maxOutputTokens: 8192 });
  });
  test("a volta de fechar mantém as ferramentas declaradas e proíbe chamá-las, nos três provedores", () => {
    const g = montarRequisicao({ provedor: "gemini", chave: "K", modelo: "gemini-3.6-flash", prompt: "p", ferramentas, mensagens, semFerramentas: true }).body as Record<string, any>;
    assert.deepEqual(g.toolConfig, { functionCallingConfig: { mode: "NONE" } });
    assert.equal(g.tools[0].functionDeclarations.length, 1);
    const c = montarRequisicao({ provedor: "claude", chave: "K", modelo: "claude-x", prompt: "p", ferramentas, mensagens, semFerramentas: true }).body as Record<string, any>;
    assert.deepEqual(c.tool_choice, { type: "none" });
    assert.equal(c.tools.length, 1);
    const o = montarRequisicao({ provedor: "openai", chave: "K", modelo: "gpt-4o", prompt: "p", ferramentas, mensagens, semFerramentas: true }).body as Record<string, any>;
    assert.equal(o.tool_choice, "none");
    const normal = montarRequisicao({ provedor: "claude", chave: "K", modelo: "claude-x", prompt: "p", ferramentas, mensagens }).body as Record<string, any>;
    assert.equal(normal.tool_choice, undefined);
  });
});
