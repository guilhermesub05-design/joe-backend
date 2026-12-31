// ─────────────────────────────────────────────────────────────────────────────
// Três provedores, um agente
//
// O Agente JOE funciona com Claude, OpenAI ou Gemini. As ferramentas e a trava
// de confirmação são as mesmas nos três — o que muda é só a LÍNGUA: cada API
// descreve ferramenta e devolve a chamada num formato próprio.
//
// Este arquivo é o tradutor. Ele converte, nos dois sentidos, entre o formato
// INTERNO do agente (que é o do Claude, porque foi o primeiro) e o formato de
// cada provedor. O loop em agente.ts não sabe qual provedor está em uso, e é
// esse o objetivo: trocar de modelo não pode virar um `if` espalhado por toda
// a lógica de segurança.
//
// Sem imports de runtime além do falhas.ts, que também é lógica pura: tradução
// precisa ser testada sem rede. Um erro aqui não dá erro de compilação — dá um agente que "não faz
// nada" ou que chama a ferramenta errada, o que é bem mais difícil de achar.
// ─────────────────────────────────────────────────────────────────────────────

import { lerFalha } from "./falhas.ts";

export type Provedor = "claude" | "openai" | "gemini";

export const NOME_DO_PROVEDOR: Record<Provedor, string> = {
  claude: "Claude (Anthropic)",
  openai: "OpenAI",
  gemini: "Gemini (Google)",
};

/**
 * Formato interno: o do Claude, com UM acréscimo — `assinatura`.
 *
 * `assinatura` é a thoughtSignature que os modelos Gemini 3 grudam nas partes
 * da resposta. Ela é opaca (não se lê, só se devolve) e o Google EXIGE que a
 * primeira chamada de ferramenta de cada passo volte no histórico com a
 * assinatura que ele emitiu. Sem ela, a segunda volta do agente toma 400:
 *
 *   "Function call is missing a thought_signature in functionCall parts. This
 *    is required for tools to work correctly, and missing thought_signature
 *    may lead to degraded model performance."
 *
 * Foi ESTE o defeito que deixou o JOE AI quebrado por semanas. A primeira
 * chamada funcionava; o modelo pedia uma ferramenta; a gente executava e, ao
 * mandar o resultado de volta, reconstruía a chamada sem a assinatura. E como
 * a frase de erro contém a palavra "model", a tradução deste arquivo lia
 * "recusou o modelo" — e mandava todo mundo olhar para o nome do modelo, que
 * sempre esteve certo.
 *
 * Mora no bloco interno (e não num mapa à parte) porque o histórico viaja
 * pelo navegador e volta; um campo no próprio bloco sobrevive à viagem sem
 * ninguém precisar lembrar dele. Claude e OpenAI não conhecem o campo: o
 * Claude recusa campo desconhecido, então ele é tirado antes (paraClaude); a
 * OpenAI monta objetos novos e nunca o vê.
 */
export type Bloco =
  | { type: "text"; text: string; assinatura?: string; assinadoPor?: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown>; assinatura?: string; assinadoPor?: string }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };

export type Mensagem = { role: "user" | "assistant"; content: string | Bloco[] };

// `assinadoPor` é o modelo que emitiu a assinatura. Existe desde que o agente
// passou a trocar de modelo quando o principal está lotado (revezamento.ts):
// a assinatura é do modelo que a gerou, e mandar a de um modelo para outro é
// pedir um 400. Quando o modelo da vez não é quem assinou, paraGemini trata a
// parte como "sem assinatura" — que é o caso que o Google documenta. Histórico
// antigo, sem o campo, continua indo como sempre foi.

export type FerramentaParaModelo = {
  nome: string;
  descricao: string;
  parametros: Record<string, unknown>;
};

export type Chaves = {
  anthropic?: string | null;
  openai?: string | null;
  gemini?: string | null;
  /**
   * A "chave reserva do Gemini" de Configurações. O resto do app a usa desde
   * sempre quando a principal estoura a cota; o agente passou a usar também
   * (ver planosPara, em agente.ts).
   */
  geminiReserva?: string | null;
  /** melhorias-117: o modelo escolhido para a conta OpenRouter da empresa (o Muse); null = o de sempre. */
  modeloOpenRouter?: string | null;
};

/**
 * Quais provedores esta conta consegue usar agora.
 *
 * A ordem não é alfabética nem arbitrária: é a ordem de qualidade que a gente
 * espera para ESTE trabalho. Agente com ferramenta é onde os modelos mais
 * diferem — não por "inteligência" geral, mas por disciplina: seguir o
 * catálogo, não inventar nome de ferramenta, não repetir a mesma consulta
 * esperando resposta diferente, parar quando já tem o que precisa.
 */
/**
 * A conta de IA conectada em Minha IA (issue #38) fica numa coluna só (settings.openai_key), seja ela de
 * qual provedor for. Sem isto, o JOE AI mandava a chave do Google para a OpenAI e respondia pela chave
 * reserva da plataforma (30/12, 13:55: "gemini … chave reserva"). Aqui ela vai para o lugar do provedor
 * dela, e a reserva sai: a conta da empresa é da empresa (a reserva que fica é a dela, nunca a da plataforma).
 */
export function encaixarContaDaEmpresa(chaves: Chaves, conta: string | null): Chaves {
  const k = (chaves.openai ?? "").trim();
  if (!k || !conta) return chaves;
  // A reserva que fica é a que veio da empresa (iaDaEmpresa só põe a da plataforma em quem não tem conta própria).
  if (conta === "google") return { ...chaves, openai: null, gemini: k };
  if (conta === "anthropic") return { ...chaves, openai: null, anthropic: k };
  return chaves; // openai, openrouter e meta seguem pelo caminho compatível com a OpenAI
}

export function provedoresDisponiveis(chaves: Chaves): Provedor[] {
  const lista: Provedor[] = [];
  if ((chaves.anthropic ?? "").trim()) lista.push("claude");
  if ((chaves.openai ?? "").trim()) lista.push("openai");
  if ((chaves.gemini ?? "").trim() || (chaves.geminiReserva ?? "").trim()) lista.push("gemini");
  return lista;
}

/**
 * Qual provedor atende esta conversa.
 *
 * Respeita a escolha da pessoa quando ela escolheu E tem chave para isso. Uma
 * preferência sem chave não vira erro: cai no melhor disponível. Preferir
 * falhar seria tecnicamente mais "correto" e pior na prática — a pessoa
 * trocaria o provedor nas configurações, esqueceria a chave, e o agente
 * pararia de funcionar sem dizer por quê.
 */
export function escolherProvedor(chaves: Chaves, preferido?: Provedor | null): Provedor | null {
  const disp = provedoresDisponiveis(chaves);
  if (disp.length === 0) return null;
  if (preferido && disp.includes(preferido)) return preferido;
  return disp[0];
}

/**
 * A FILA de provedores a tentar, na ordem.
 *
 * É diferente de `escolherProvedor`, que devolve um só. Aqui a ideia é que a
 * chave seja um detalhe: se a do cliente estourou a cota do dia, o agente não
 * pode parar de trabalhar no meio da demanda dele — passa para a próxima e
 * segue. É o mesmo princípio da chave reserva do Gemini que o app já tem, só
 * que entre provedores diferentes.
 *
 * O preferido vai na frente; o resto segue na ordem padrão, sem repetir.
 */
export function ordemDeTentativa(chaves: Chaves, preferido?: Provedor | null): Provedor[] {
  const disp = provedoresDisponiveis(chaves);
  if (preferido && disp.includes(preferido)) {
    return [preferido, ...disp.filter((p) => p !== preferido)];
  }
  return disp;
}

/**
 * Este erro justifica tentar OUTRO provedor?
 *
 * Só quando o problema é da conta ou do serviço — chave recusada, cota
 * estourada, servidor fora do ar. Um 400 é quase sempre culpa nossa (esquema
 * de ferramenta malformado, mensagem inválida), e revezar nesse caso seria
 * pedir o mesmo erro três vezes, gastando dinheiro em três contas e escondendo
 * um defeito que precisa aparecer.
 */
export function valeTentarOutroProvedor(status: number): boolean {
  return status === 401 || status === 403 || status === 429 || status === 404 || status >= 500;
}

export function chaveDoProvedor(p: Provedor, chaves: Chaves): string {
  const k = p === "claude" ? chaves.anthropic : p === "openai" ? chaves.openai : chaves.gemini;
  return (k ?? "").trim();
}

// ── Modelos padrão ──────────────────────────────────────────────────
// Escolhidos pelo equilíbrio entre seguir instrução e custo. Todos podem ser
// trocados por variável de ambiente sem tocar no código.
export const MODELO_PADRAO: Record<Provedor, string> = {
  claude: "claude-sonnet-5-5", // o Sonnet atual (out/2026); AGENTE_MODELO_CLAUDE troca sem publicar
  openai: "gpt-4o",
  gemini: "gemini-3.6-flash",
};

/**
 * O valor que o Google documenta para quando a assinatura verdadeira não
 * existe — conversa que veio de outro modelo, ou histórico antigo. Ele avisa
 * que usar isso fora desses casos é "fortemente desaconselhado", e aqui só é
 * usado neles: quando o bloco não tem a assinatura real.
 * https://ai.google.dev/gemini-api/docs/generate-content/thought-signatures
 */
export const ASSINATURA_SUBSTITUTA = "skip_thought_signature_validator";

// ─────────────────────────────────────────────────────────────────────────────
// Ida: o que mandamos para o provedor
// ─────────────────────────────────────────────────────────────────────────────

export type Requisicao = {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
};

// ── O raciocínio do Gemini 3 em diante (melhorias-73) ──────────────────────
// Sem dizer nada, o 3.6 Flash raciocina no nível "medium" (o 3 Flash, no "high"): cada volta do JOE AI levava
// uns 10 s, e uma pergunta de 4 voltas estourava os 50 s (15/11, 22:00). "low" é o nível que o Google indica para
// menor demora e custo, e vale em todos os Gemini 3 e 4. AGENTE_GEMINI_RACIOCINIO troca sem publicar.
// O 2.5 não aceita thinkingLevel (lá era thinkingBudget): nele, nada vai.
// https://ai.google.dev/gemini-api/docs/generate-content/thinking
export const NIVEIS_DE_RACIOCINIO = ["minimal", "low", "medium", "high"] as const;
export function nivelDeRaciocinioGemini(modelo: string, ambiente: string | undefined = process.env.AGENTE_GEMINI_RACIOCINIO): string | null {
  if (!/^(?:models\/)?gemini-(?:[3-9]|[1-9]\d)(?:[.-]|$)/i.test(String(modelo ?? "").trim())) return null;
  const v = String(ambiente ?? "").trim().toLowerCase();
  return (NIVEIS_DE_RACIOCINIO as readonly string[]).includes(v) ? v : "low";
}

export function montarRequisicao(opts: {
  provedor: Provedor;
  chave: string;
  modelo: string;
  prompt: string;
  ferramentas: FerramentaParaModelo[];
  mensagens: Mensagem[];
  baseUrl?: string;
  maxTokens?: number;
  /** A volta de fechamento (melhorias-73): as ferramentas continuam declaradas, mas o modelo só pode responder. */
  semFerramentas?: boolean;
}): Requisicao {
  // 8192, e não 2048 como antes, POR UM MOTIVO ESPECÍFICO.
  //
  // Nos modelos Gemini 3 o raciocínio do modelo sai do MESMO orçamento de
  // maxOutputTokens, e nos `flash` o raciocínio não pode ser desligado — só
  // reduzido. Com 2048, o modelo gastava a cota inteira pensando e devolvia
  // HTTP 200 com finishReason MAX_TOKENS e NENHUM texto. Era exatamente o
  // sintoma: o JOE AI parava de responder, sem erro em lugar nenhum.
  //
  // O resto do app (lib/gemini.ts) sempre usou 8192 e 32768 — e nunca quebrou.
  // Era só o Agente que estava apertado; o valor aqui alinha os dois.
  const max = opts.maxTokens ?? 8192;

  if (opts.provedor === "claude") {
    const base = opts.baseUrl ?? "https://api.anthropic.com";
    return {
      url: `${base}/v1/messages`,
      headers: {
        "Content-Type": "application/json",
        "x-api-key": opts.chave,
        "anthropic-version": "2023-06-01",
      },
      body: {
        model: opts.modelo,
        max_tokens: max,
        system: opts.prompt,
        tools: opts.ferramentas.map((f) => ({
          name: f.nome,
          description: f.descricao,
          input_schema: f.parametros,
        })),
        ...(opts.semFerramentas ? { tool_choice: { type: "none" } } : {}),
        messages: paraClaude(opts.mensagens),
      },
    };
  }

  if (opts.provedor === "openai") {
    const base = opts.baseUrl ?? "https://api.openai.com/v1";
    return {
      url: `${base}/chat/completions`,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${opts.chave}` },
      body: {
        model: opts.modelo,
        max_tokens: max,
        tools: opts.ferramentas.map((f) => ({
          type: "function",
          function: { name: f.nome, description: f.descricao, parameters: f.parametros },
        })),
        ...(opts.semFerramentas ? { tool_choice: "none" } : {}),
        messages: [{ role: "system", content: opts.prompt }, ...paraOpenAi(opts.mensagens)],
      },
    };
  }

  // Gemini. A chave vai na URL porque é assim que a API do Google aceita — e
  // por isso ela nunca deve aparecer em log de requisição.
  const base = opts.baseUrl ?? "https://generativelanguage.googleapis.com/v1beta";
  const nivel = nivelDeRaciocinioGemini(opts.modelo);
  return {
    url: `${base}/models/${opts.modelo}:generateContent?key=${encodeURIComponent(opts.chave)}`,
    headers: { "Content-Type": "application/json" },
    body: {
      systemInstruction: { parts: [{ text: opts.prompt }] },
      tools: [
        {
          functionDeclarations: opts.ferramentas.map((f) => ({
            name: f.nome,
            description: f.descricao,
            parameters: limparEsquemaGemini(f.parametros),
          })),
        },
      ],
      ...(opts.semFerramentas ? { toolConfig: { functionCallingConfig: { mode: "NONE" } } } : {}),
      contents: paraGemini(opts.mensagens, opts.modelo),
      generationConfig: { maxOutputTokens: max, ...(nivel ? { thinkingConfig: { thinkingLevel: nivel } } : {}) },
    },
  };
}

/**
 * O Gemini recusa o esquema inteiro se encontrar uma chave que ele não
 * conhece. `additionalProperties` e `$schema`, que são JSON Schema legítimo e
 * passam nos outros dois, derrubam a chamada com um 400 cujo texto não diz
 * qual campo é o culpado. Então a limpeza é preventiva e recursiva.
 */
export function limparEsquemaGemini(esquema: Record<string, unknown>): Record<string, unknown> {
  const PERMITIDAS = new Set(["type", "description", "properties", "required", "items", "enum", "nullable"]);

  // Dentro de `properties` as chaves são NOMES DE CAMPO escolhidos por nós
  // ("coluna", "lead_id"), não palavras do JSON Schema. Filtrá-las pela lista
  // acima apagaria os parâmetros e entregaria ao modelo uma ferramenta sem
  // argumento nenhum — que ele chamaria vazia, sem erro visível. Por isso o
  // mapa de propriedades tem passagem própria: preserva as chaves, limpa só os
  // valores.
  const limpaMapa = (v: unknown): Record<string, unknown> => {
    const saida: Record<string, unknown> = {};
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const [campo, def] of Object.entries(v as Record<string, unknown>)) {
        saida[campo] = limpa(def);
      }
    }
    return saida;
  };

  const limpa = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(limpa);
    if (v && typeof v === "object") {
      const saida: Record<string, unknown> = {};
      for (const [k, valor] of Object.entries(v as Record<string, unknown>)) {
        if (!PERMITIDAS.has(k)) continue;
        if (k === "properties") saida[k] = limpaMapa(valor);
        // O Gemini quer o tipo em MAIÚSCULAS ("STRING", "OBJECT").
        else if (k === "type" && typeof valor === "string") saida[k] = valor.toUpperCase();
        // `enum` e `required` são listas de valores literais: limpar cada item
        // como se fosse esquema transformaria "Ganho" em objeto vazio.
        else if (k === "enum" || k === "required") saida[k] = valor;
        else saida[k] = limpa(valor);
      }
      return saida;
    }
    return v;
  };
  return limpa(esquema) as Record<string, unknown>;
}

/**
 * O histórico, do jeito que o Claude aceita.
 *
 * O formato interno É o do Claude — com exceção da `assinatura` do Gemini. A
 * API da Anthropic recusa campo que não conhece, então uma conversa que começou
 * no Gemini e revezou para o Claude levaria 400 por causa de um campo que nem é
 * dele. Aqui ele sai; o resto passa como está.
 */
function paraClaude(mensagens: Mensagem[]): Mensagem[] {
  return mensagens.map((m) => {
    if (typeof m.content === "string") return m;
    return {
      role: m.role,
      content: m.content.map((b) => {
        if (b.type === "tool_result") return b;
        const { assinatura: _descartada, assinadoPor: _tambem, ...resto } = b;
        return resto as Bloco;
      }),
    };
  });
}

function paraOpenAi(mensagens: Mensagem[]): Record<string, unknown>[] {
  const saida: Record<string, unknown>[] = [];
  for (const m of mensagens) {
    if (typeof m.content === "string") {
      saida.push({ role: m.role, content: m.content });
      continue;
    }
    const textos = m.content.filter((b): b is Extract<Bloco, { type: "text" }> => b.type === "text");
    const usos = m.content.filter((b): b is Extract<Bloco, { type: "tool_use" }> => b.type === "tool_use");
    const resultados = m.content.filter((b): b is Extract<Bloco, { type: "tool_result" }> => b.type === "tool_result");

    if (usos.length || (m.role === "assistant" && textos.length)) {
      saida.push({
        role: "assistant",
        content: textos.map((t) => t.text).join("\n") || null,
        ...(usos.length
          ? {
              tool_calls: usos.map((u) => ({
                id: u.id,
                type: "function",
                // Na OpenAI os argumentos viajam como STRING de JSON, não como
                // objeto. Mandar objeto aqui devolve 400.
                function: { name: u.name, arguments: JSON.stringify(u.input ?? {}) },
              })),
            }
          : {}),
      });
    }
    // Cada resultado é uma mensagem própria, de papel "tool" — ao contrário do
    // Claude, que junta todos num único turno de usuário.
    for (const r of resultados) {
      saida.push({ role: "tool", tool_call_id: r.tool_use_id, content: r.content });
    }
    if (m.role === "user" && textos.length && !resultados.length && !usos.length) {
      saida.push({ role: "user", content: textos.map((t) => t.text).join("\n") });
    }
  }
  return saida;
}

function paraGemini(mensagens: Mensagem[], modelo?: string): Record<string, unknown>[] {
  // O Gemini casa resultado com chamada pelo NOME da função; os outros dois
  // usam um id. Então, antes de traduzir, monta-se o mapa id → nome varrendo
  // as chamadas do próprio histórico.
  //
  // Parecia mais simples ler o nome de dentro do id (a gente mesmo o fabrica
  // no formato "gem_0_nome"), e funcionava — até a pessoa trocar de provedor
  // no meio da conversa. O histórico viaja com o cliente, então uma conversa
  // que começou no Claude chega aqui com ids do Claude, e o nome não estaria
  // lá. O mapa resolve para qualquer origem.
  const nomePorId = new Map<string, string>();
  for (const m of mensagens) {
    if (typeof m.content === "string") continue;
    for (const b of m.content) if (b.type === "tool_use") nomePorId.set(b.id, b.name);
  }

  const saida: Record<string, unknown>[] = [];
  for (const m of mensagens) {
    const papel = m.role === "assistant" ? "model" : "user";
    if (typeof m.content === "string") {
      saida.push({ role: papel, parts: [{ text: m.content }] });
      continue;
    }
    const parts: Record<string, unknown>[] = [];
    let primeiraChamadaDoPasso = true;
    // Assinatura de OUTRO modelo não serve para este (ver `assinadoPor`).
    const assinaturaDe = (b: { assinatura?: string; assinadoPor?: string }): string | undefined =>
      b.assinatura && (!b.assinadoPor || !modelo || b.assinadoPor === modelo) ? b.assinatura : undefined;
    for (const b of m.content) {
      if (b.type === "text") {
        const assinatura = assinaturaDe(b);
        parts.push(assinatura ? { text: b.text, thoughtSignature: assinatura } : { text: b.text });
      } else if (b.type === "tool_use") {
        const parte: Record<string, unknown> = { functionCall: { name: b.name, args: b.input ?? {} } };
        const assinatura = assinaturaDe(b);
        if (assinatura) {
          parte.thoughtSignature = assinatura;
        } else if (primeiraChamadaDoPasso) {
          // Chamada SEM assinatura: veio de outro provedor (a conversa revezou
          // do Claude ou da OpenAI para cá) ou de um histórico anterior a este
          // conserto. O Google documenta este valor exatamente para "transferir
          // um rastro de outro modelo". Só vai na PRIMEIRA chamada do passo,
          // que é a única que ele valida — nas paralelas seguintes, a regra
          // dele é justamente não ter assinatura.
          parte.thoughtSignature = ASSINATURA_SUBSTITUTA;
        }
        // Sem checar o papel: tool_use só existe em mensagem do modelo. Escrevi
        // `papel === "model"` aqui na primeira versão e a mutação mostrou que a
        // condição nunca podia ser falsa.
        primeiraChamadaDoPasso = false;
        parts.push(parte);
      } else if (b.type === "tool_result") {
        parts.push({
          functionResponse: {
            name: nomePorId.get(b.tool_use_id) ?? nomeDoId(b.tool_use_id),
            response: { resultado: seguroJson(b.content) },
          },
        });
      }
    }
    if (parts.length) saida.push({ role: papel, parts });
  }
  return saida;
}

function seguroJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return { texto: s };
  }
}

/** O Gemini não dá id às chamadas; a gente fabrica um que carrega o nome. */
export function idDoGemini(nome: string, indice: number): string {
  return `gem_${indice}_${nome}`;
}
function nomeDoId(id: string): string {
  const m = /^gem_\d+_(.+)$/.exec(id);
  return m ? m[1] : id;
}

// ─────────────────────────────────────────────────────────────────────────────
// Volta: o que o provedor respondeu
// ─────────────────────────────────────────────────────────────────────────────

/**
 * `motivoDeParada` existe por causa de uma falha que não deixava rastro.
 *
 * Um modelo pode devolver HTTP 200 com ZERO conteúdo — acontece quando ele
 * esgota o orçamento de tokens antes de escrever a resposta. Sem este campo,
 * `blocos` vinha vazio e o agente tratava isso como sucesso: estado "pronto",
 * texto "". Na tela, o JOE AI simplesmente não respondia; no log, nada. É o
 * pior tipo de defeito — o que não deixa nem mensagem para procurar.
 *
 * Guardar o motivo é o que permite dizer "acabaram os tokens" em vez de "".
 */
export type Leitura = { blocos: Bloco[]; parouPorFerramenta: boolean; motivoDeParada?: string };

export function lerResposta(provedor: Provedor, json: unknown): Leitura {
  const d = (json ?? {}) as Record<string, any>;

  if (provedor === "claude") {
    const blocos = Array.isArray(d.content) ? (d.content as Bloco[]) : [];
    return { blocos, parouPorFerramenta: d.stop_reason === "tool_use",
             motivoDeParada: d.stop_reason ? String(d.stop_reason) : undefined };
  }

  if (provedor === "openai") {
    const msg = d.choices?.[0]?.message ?? {};
    const blocos: Bloco[] = [];
    if (typeof msg.content === "string" && msg.content.trim()) {
      blocos.push({ type: "text", text: msg.content });
    }
    const chamadas = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    for (const c of chamadas) {
      blocos.push({
        type: "tool_use",
        id: String(c?.id ?? ""),
        name: String(c?.function?.name ?? ""),
        // Argumentos vêm como string de JSON — e às vezes como string vazia,
        // para ferramenta sem parâmetro. Um JSON.parse solto aqui derruba o
        // agente inteiro por causa de uma ferramenta sem argumento.
        input: (seguroJson(String(c?.function?.arguments ?? "{}")) ?? {}) as Record<string, unknown>,
      });
    }
    const razao = d.choices?.[0]?.finish_reason;
    return { blocos, parouPorFerramenta: chamadas.length > 0,
             motivoDeParada: razao ? String(razao) : undefined };
  }

  // Gemini
  const parts = d.candidates?.[0]?.content?.parts ?? [];
  const blocos: Bloco[] = [];
  let i = 0;
  for (const p of parts) {
    // A assinatura é irmã do conteúdo na MESMA parte: { functionCall, thoughtSignature }.
    // Ela vai junto com o bloco que nasce desta parte, e só com ele — trocar
    // de parte é devolver a assinatura errada, que o Google também recusa.
    const assinatura = typeof p?.thoughtSignature === "string" && p.thoughtSignature
      ? { assinatura: p.thoughtSignature as string }
      : {};
    if (typeof p?.text === "string" && p.text.trim()) {
      blocos.push({ type: "text", text: p.text, ...assinatura });
    }
    if (p?.functionCall) {
      const nome = String(p.functionCall.name ?? "");
      blocos.push({
        type: "tool_use",
        id: idDoGemini(nome, i++),
        name: nome,
        input: (p.functionCall.args ?? {}) as Record<string, unknown>,
        ...assinatura,
      });
    }
    // Parte só com assinatura e sem texto é descartada de propósito. O Google
    // só EXIGE a assinatura nas chamadas de ferramenta; nas demais ela é
    // recomendada. E um bloco de texto vazio no histórico derruba o Claude
    // ("text content blocks must be non-empty") se a conversa revezar para ele.
  }
  const razao = d.candidates?.[0]?.finishReason;
  return {
    blocos,
    parouPorFerramenta: blocos.some((b) => b.type === "tool_use"),
    motivoDeParada: razao ? String(razao) : undefined,
  };
}

/**
 * Traduz o erro HTTP do provedor para algo que a pessoa consiga agir.
 *
 * Os três dizem a mesma coisa com códigos e palavras diferentes; quem está
 * vendendo não deveria precisar saber de qual API veio o 401.
 */
/**
 * `contexto` existe para a mensagem se explicar sozinha.
 *
 * A versão anterior dizia "não reconheceu o modelo configurado para o Agente.
 * Confira a variável de ambiente do modelo" — verdadeira e inútil: não dizia
 * QUAL modelo nem para ONDE a requisição foi. Custou duas rodadas de ida e
 * volta para descobrir que o problema podia ser o endereço, não o nome.
 *
 * Um erro que nomeia o que tentou é um erro que a pessoa resolve sozinha.
 */
export type ContextoDoErro = { modelo?: string; endereco?: string; disponiveis?: readonly string[] };

/** O erro é sobre o NOME do modelo? É quando vale a pena listar os que existem. */
/**
 * Frases que de fato dizem "este modelo não existe / você não tem acesso".
 *
 * A versão anterior era `/model/i` — qualquer menção à palavra. Foi o que fez
 * o erro de assinatura do Gemini 3 ("...may lead to degraded MODEL
 * performance") virar "recusou o modelo gemini-3.6-flash" na tela, por
 * semanas. O modelo estava certo o tempo todo; a frase só continha a palavra.
 *
 * Aqui entra só o que os três provedores escrevem quando o problema É o nome:
 *   Gemini   — "models/x is not found for API version v1beta, or is not supported for generateContent"
 *   OpenAI   — "The model `x` does not exist or you do not have access to it." / model_not_found
 *   Claude   — not_found_error com "model: x"
 */
const FALA_DE_MODELO: readonly RegExp[] = [
  // A janela depois de "model" vai até o fim da FRASE, e fim de frase é ponto
  // seguido de espaço — não o ponto de "gemini-3.6" ou "gpt-4.1". A primeira
  // versão usava [^.] e o teste mostrou o estrago: a mensagem verdadeira do
  // Google, "models/gemini-3.6-flash is not found…", deixava de ser lida como
  // erro de modelo, porque a janela parava no "3.".
  /\bmodels?\b(?:[^.]|\.(?=\w)){0,120}\b(not found|does not exist|not supported for)\b/i,
  /\bmodels?\b(?:[^.]|\.(?=\w)){0,80}\bis (invalid|unknown|not supported)\b/i,
  // "invalid model name", "unknown model"
  /\b(unknown|invalid|unsupported)\s+models?\b/i,
  /model_not_found/i,
  /do(?:es)? not have access to (?:the )?models?\b/i,
  /not_found_error[^}]{0,200}\bmodel/i,
];

/** Erro de assinatura de raciocínio (Gemini 3). Não é sobre o modelo. */
export function ehErroDeAssinatura(corpo: string): boolean {
  return /thought_?signature/i.test(corpo);
}

export function ehErroDeModelo(status: number, corpo: string): boolean {
  if (status !== 400 && status !== 404) return false;
  // Não há exclusão explícita para erro de assinatura aqui, e isso é de
  // propósito: com os padrões acima, a frase do Google ("degraded model
  // performance") já não casa com nenhum — a primeira versão tinha a exclusão
  // e a mutação mostrou que ela não mudava nada. Quem garante é o teste que
  // exige `false` para essa frase exata.
  return FALA_DE_MODELO.some((r) => r.test(corpo));
}

/**
 * Onde cada provedor lista os modelos que a chave enxerga.
 *
 * Existe porque "ajuste a variável para um modelo que essa chave enxergue" é um
 * conselho que deixa a pessoa exatamente onde ela estava: ela não tem como
 * saber quais são. Os três provedores expõem essa lista, e perguntar custa uma
 * requisição — só quando já deu erro.
 */
export function urlDeListarModelos(provedor: Provedor, chave: string, baseUrl?: string): { url: string; headers: Record<string, string> } {
  if (provedor === "gemini") {
    const base = baseUrl ?? "https://generativelanguage.googleapis.com/v1beta";
    return { url: `${base}/models?key=${encodeURIComponent(chave)}`, headers: {} };
  }
  if (provedor === "openai") {
    return { url: `${baseUrl ?? "https://api.openai.com/v1"}/models`, headers: { Authorization: `Bearer ${chave}` } };
  }
  return {
    url: `${baseUrl ?? "https://api.anthropic.com/v1"}/models`,
    headers: { "x-api-key": chave, "anthropic-version": "2023-06-01" },
  };
}

/**
 * Extrai os nomes de modelo de qualquer uma das três respostas.
 *
 * Tolerante de propósito: isto roda quando algo JÁ deu errado, e uma exceção
 * aqui trocaria um erro explicativo por um erro genérico — piorando justamente
 * o momento em que a pessoa mais precisa de informação.
 */
export function lerListaDeModelos(json: unknown): string[] {
  const j = json as { models?: unknown[]; data?: unknown[] } | null;
  const linhas = (j?.models ?? j?.data ?? []) as
    { name?: string; id?: string; supportedGenerationMethods?: unknown }[];
  if (!Array.isArray(linhas)) return [];
  return linhas
    .filter((m) => {
      // A conta do Google enxerga muito mais que modelos de conversa: geração
      // de vídeo (veo), de música (lyria), de imagem. Sugerir um desses para
      // AGENTE_MODELO_GEMINI é mandar a pessoa para um beco — e foi
      // exatamente o que a tela chegou a mostrar. Quando o provedor diz quais
      // métodos o modelo aceita, só entra quem conversa.
      const metodos = m?.supportedGenerationMethods;
      if (!Array.isArray(metodos)) return true;   // OpenAI/Anthropic não declaram
      return metodos.some((x) => /generateContent/i.test(String(x)));
    })
    .map((m) => String(m?.name ?? m?.id ?? "").replace(/^models\//, "").trim())
    .filter(Boolean)
    .sort();
}

/**
 * A parte da mensagem que diz o que USAR no lugar.
 *
 * Mostra poucos nomes: uma lista de quarenta modelos numa caixa de erro é tão
 * inútil quanto nenhuma.
 *
 * QUAIS seis, aí está o problema — e eu já errei isto uma vez, na cara do
 * usuário. A primeira versão ordenava de trás para frente, com o raciocínio de
 * que o número da versão está dentro do nome e ordem invertida traria os mais
 * novos. O raciocínio valia para nomes de uma família só; a conta do Google
 * tem várias. Ordem alfabética invertida trouxe `veo`, `nano-banana` e
 * `lyria` — vídeo, imagem e música — e a tela sugeriu que a pessoa apontasse o
 * AGENTE_MODELO_GEMINI para um gerador de vídeo.
 *
 * Agora a escolha é por PARENTESCO com o modelo recusado: primeiro os que
 * compartilham o prefixo de família dele (gemini-… quando o recusado é
 * gemini-…), e dentro do grupo a ordem invertida, que continua boa para
 * separar versão nova de versão velha DENTRO de uma família.
 *
 * A outra metade do conserto está no lerListaDeModelos, que só deixa entrar
 * modelo capaz de conversar. As duas juntas: a lista certa, na ordem certa.
 */
function familia(modelo: string): string {
  return (modelo.split(/[-.]/)[0] ?? "").toLowerCase();
}

function sugestao(c: ContextoDoErro): string {
  const lista = c.disponiveis ?? [];
  if (!lista.length) return "";
  const alvo = familia(c.modelo ?? "");
  const invertida = [...lista].reverse();
  const parentes = alvo ? invertida.filter((m) => familia(m) === alvo) : [];
  const resto = invertida.filter((m) => !parentes.includes(m));
  const mostrar = [...parentes, ...resto].slice(0, 6);
  const sobram = lista.length - mostrar.length;
  return ` Essa chave enxerga: ${mostrar.join(", ")}${sobram > 0 ? ` (e mais ${sobram})` : ""}.`;
}

/**
 * A frase do próprio provedor, quando o erro é de REQUISIÇÃO (4xx nosso).
 *
 * Esta função existe porque a tradução deste arquivo me enganou três vezes
 * seguidas. Um 400 cujo corpo contém a palavra "model" era classificado como
 * "modelo não reconhecido", e a tela passava semanas repetindo isso com toda
 * confiança — enquanto a causa podia ser outra. Quem sabia a verdade era o
 * Google, e a gente jogava a fala dele fora.
 *
 * A regra vale só para 4xx: um 400 é defeito NOSSO, e a frase do provedor
 * aponta o campo. Em 5xx continua escondido — ali o corpo traz rastro de pilha
 * do servidor deles, que não diz nada a quem está vendendo.
 *
 * O texto vem cortado e sem quebra de linha porque cai dentro de uma caixa de
 * mensagem, não num terminal.
 */
export function oQueOProvedorDisse(corpo: string, nome = "O provedor"): string {
  const cru = (corpo ?? "").trim();
  if (!cru) return "";
  let frase = cru;
  try {
    const j = JSON.parse(cru);
    frase = String(j?.error?.message ?? j?.message ?? cru);
  } catch {
    // Corpo que não é JSON entra como veio — ainda é mais informação que nada.
  }
  frase = frase.replace(/\s+/g, " ").trim();
  if (!frase) return "";
  return ` ${nome} respondeu: "${frase.slice(0, 220)}${frase.length > 220 ? "…" : ""}"`;
}

export function traduzirErroHttp(
  provedor: Provedor,
  status: number,
  corpo: string,
  contexto: ContextoDoErro = {},
): string {
  const nome = NOME_DO_PROVEDOR[provedor];
  const oQueTentou = [
    contexto.modelo ? `modelo "${contexto.modelo}"` : "",
    contexto.endereco ? `em ${contexto.endereco}` : "",
  ].filter(Boolean).join(" ");
  const falha = lerFalha(status, corpo);
  // O Google responde 400 (não 401) para chave inválida ou vencida.
  if (status === 401 || status === 403 || falha.tipo === "chave") {
    return `A chave ${nome} foi recusada. Confira em Configurações se ela está correta e ativa.`;
  }
  if (status === 429) {
    // A frase do Google fala em "quota" e "billing" até quando o problema é só
    // o ritmo por minuto — a primeira versão lia isso como "sem crédito" e
    // mandava a pessoa ao painel de cobrança à toa. Quem distingue é o detalhe
    // estruturado do corpo, que lerFalha extrai.
    const doModelo = contexto.modelo ? ` no modelo "${contexto.modelo}"` : "";
    const limite = falha.limite
      ? ` (${falha.limite}${doModelo}${falha.gratuito ? ", plano gratuito" : ""})`
      : falha.gratuito ? " (plano gratuito)" : "";
    if (falha.tipo === "cota-minuto") {
      const pediu = falha.esperarMs != null ? ` A ${nome} pediu ${Math.ceil(falha.esperarMs / 1000)}s de espera.` : "";
      return `Limite de requisições da ${nome} atingido${limite}. Espere alguns segundos e tente de novo.${pediu}`;
    }
    if (falha.limite?.startsWith("0 ")) {
      return `A chave ${nome} não tem cota${doModelo} no plano dela (limite zero). Ative o faturamento da chave ou troque o modelo em AGENTE_MODELO_${provedor === "claude" ? "CLAUDE" : provedor === "openai" ? "OPENAI" : "GEMINI"}.`;
    }
    if (falha.gratuito) {
      return `A cota gratuita do dia da chave ${nome} acabou${limite}. Ela volta sozinha na virada do dia no horário do Pacífico (4h ou 5h em Brasília). Para não depender disso, ative o faturamento da chave no Google AI Studio ou cadastre uma chave reserva em Configurações.`;
    }
    return `A conta ${nome} está sem crédito ou estourou a cota${limite}. Confira o painel de cobrança lá.`;
  }
  if (status === 404) {
    return oQueTentou
      ? `A ${nome} não encontrou o ${oQueTentou}. Se o endereço estiver certo, é o nome do modelo que não existe lá.${sugestao(contexto)}`
      : `A conta ${nome} não tem acesso ao modelo usado pelo Agente. Confira o plano dela.`;
  }
  if (status === 400 && ehErroDeAssinatura(corpo)) {
    // Não deveria mais acontecer — as assinaturas agora voltam no histórico.
    // Se acontecer, a frase tem que apontar para o lugar certo: é defeito do
    // JOE ao montar a conversa, não da chave nem do nome do modelo.
    return `A ${nome} recusou a conversa porque faltou a assinatura de raciocínio de uma chamada de ferramenta. `
      + `É um defeito do JOE ao montar o histórico, não da sua chave nem do modelo — me avise.`
      + oQueOProvedorDisse(corpo, `A ${nome}`);
  }
  if (status === 400 && ehErroDeModelo(status, corpo)) {
    if (!oQueTentou) return `A ${nome} não reconheceu o modelo configurado para o Agente. Confira a variável de ambiente do modelo.`;
    const variavel = `AGENTE_MODELO_${provedor === "claude" ? "CLAUDE" : provedor === "openai" ? "OPENAI" : "GEMINI"}`;
    return `A ${nome} recusou o ${oQueTentou}. Ajuste ${variavel}.${sugestao(contexto)}${oQueOProvedorDisse(corpo, `A ${nome}`)}`;
  }
  if (status >= 500) {
    // "Alta demanda" é a frase do Google para modelo lotado. Diz de quem é o
    // problema — sem isso a pessoa acha que o JOE quebrou — e continua sem
    // mostrar o corpo do 5xx, que em outros provedores é rastro de pilha.
    if (/high demand|overloaded|UNAVAILABLE|capacity/i.test(corpo)) {
      const qual = contexto.modelo ? `o modelo "${contexto.modelo}"` : "o modelo";
      return `A ${nome} está instável neste momento: ${qual} está com alta demanda do lado deles, não é defeito do JOE. Tente de novo em alguns segundos.`;
    }
    return `A ${nome} está instável neste momento. Tente de novo em alguns segundos.`;
  }
  // QUALQUER 4xx carrega a fala do provedor, não só o que fala de modelo.
  //
  // Meu teste descobriu isto ao vivo: um 400 sobre o esquema das ferramentas
  // ("Unknown name X at tools[0].function_declarations[0]") não contém a
  // palavra "model", escapava do ramo acima e caía aqui — virando "respondeu
  // com erro 400, tente de novo em instantes". Conselho inútil e, pior,
  // errado: tentar de novo não conserta esquema malformado, e a frase que
  // dizia qual campo era o culpado ia para o lixo.
  //
  // 4xx é defeito NOSSO e a frase aponta o campo. 5xx continua opaco, e o que
  // garante isso é o ramo do 500 ACIMA, não uma condição aqui: escrevi
  // `status < 500` na primeira versão e a mutação mostrou que nenhum teste
  // notava a diferença — porque 5xx nunca chega até esta linha. Condição que
  // não pode ser falsa não protege nada; quem protege é o teste que exige a
  // mensagem "instável" no 500, e esse existe.
  if (status >= 400) {
    return `A ${nome} recusou a requisição (erro ${status}).${oQueOProvedorDisse(corpo, `A ${nome}`)}`;
  }
  return `A ${nome} respondeu com erro ${status}. Tente de novo em instantes.`;
}
