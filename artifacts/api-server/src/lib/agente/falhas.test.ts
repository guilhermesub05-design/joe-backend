import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  lerFalha,
  lerFalhaDeExcecao,
  escolherModelosReserva,
  semSegredos,
  resumirFalha,
  tempoDeDescanso,
  Descansos,
} from "./falhas.ts";
import { traduzirErroHttp, montarRequisicao, ASSINATURA_SUBSTITUTA, type Mensagem } from "./provedores.ts";

// ── Corpos reais ────────────────────────────────────────────────────────────
// O primeiro é cópia exata do log do JOE local em 28/09/2026 13:51:09. Os
// outros seguem o formato que o Google, a OpenAI e a Anthropic documentam.

const GOOGLE_503_ALTA_DEMANDA = `{
  "error": {
    "code": 503,
    "message": "This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.",
    "status": "UNAVAILABLE"
  }
}
`;

function google429(quotaId: string, valor: string, espera = "7s"): string {
  return JSON.stringify({
    error: {
      code: 429,
      message:
        "You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://ai.google.dev/gemini-api/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/usage?tab=rate-limit. \n"
        + `* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: ${valor}, model: gemini-3.6-flash\nPlease retry in 7.419497319s.`,
      status: "RESOURCE_EXHAUSTED",
      details: [
        {
          "@type": "type.googleapis.com/google.rpc.QuotaFailure",
          violations: [{
            quotaMetric: "generativelanguage.googleapis.com/generate_content_free_tier_requests",
            quotaId,
            quotaDimensions: { location: "global", model: "gemini-3.6-flash" },
            quotaValue: valor,
          }],
        },
        { "@type": "type.googleapis.com/google.rpc.Help", links: [{ description: "Learn more", url: "https://ai.google.dev/gemini-api/docs/rate-limits" }] },
        { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: espera },
      ],
    },
  });
}

const GOOGLE_429_MINUTO = google429("GenerateRequestsPerMinutePerProjectPerModel-FreeTier", "10");
const GOOGLE_429_DIA = google429("GenerateRequestsPerDayPerProjectPerModel-FreeTier", "20", "3600s");
const GOOGLE_429_ZERO = google429("GenerateRequestsPerDayPerProjectPerModel-FreeTier", "0");

const GOOGLE_400_CHAVE = JSON.stringify({
  error: {
    code: 400,
    message: "API key not valid. Please pass a valid API key.",
    status: "INVALID_ARGUMENT",
    details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "API_KEY_INVALID", domain: "googleapis.com" }],
  },
});

const GOOGLE_404_MODELO = JSON.stringify({
  error: {
    code: 404,
    message: "models/gemini-9-flash is not found for API version v1beta, or is not supported for generateContent. Call ListModels to see the list of available models and their supported methods.",
    status: "NOT_FOUND",
  },
});

const OPENAI_429_SEM_CREDITO = JSON.stringify({
  error: { message: "You exceeded your current quota, please check your plan and billing details.", type: "insufficient_quota", param: null, code: "insufficient_quota" },
});

const ANTHROPIC_529 = JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } });
const ANTHROPIC_400_SEM_CREDITO = JSON.stringify({
  type: "error",
  error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits." },
});

describe("lerFalha: o que o provedor quis dizer", () => {
  test("o 503 de 28/09 é sobrecarga, com a frase do Google", () => {
    const f = lerFalha(503, GOOGLE_503_ALTA_DEMANDA);
    assert.equal(f.tipo, "sobrecarga");
    assert.equal(f.status, 503);
    assert.match(f.frase, /high demand/);
    assert.equal(/\n/.test(f.frase), false);
  });

  test("429 por minuto NÃO é falta de crédito, e traz limite e espera", () => {
    const f = lerFalha(429, GOOGLE_429_MINUTO);
    assert.equal(f.tipo, "cota-minuto");
    assert.equal(f.limite, "10 por minuto");
    assert.equal(f.gratuito, true);
    assert.equal(f.esperarMs, 7000);
  });

  test("429 por dia é cota esgotada", () => {
    const f = lerFalha(429, GOOGLE_429_DIA);
    assert.equal(f.tipo, "cota-dia");
    assert.equal(f.limite, "20 por dia");
    assert.equal(f.esperarMs, 3_600_000);
  });

  test("cota zero é definitiva, mesmo vindo pedindo 7 s de espera", () => {
    const f = lerFalha(429, GOOGLE_429_ZERO);
    assert.equal(f.tipo, "cota-dia");
    assert.equal(f.limite, "0 por dia");
    // Modelo fora do plano gratuito: o Google responde limite 0 também na cota POR MINUTO.
    const porMinutoZero = lerFalha(429, google429("GenerateRequestsPerMinutePerProjectPerModel-FreeTier", "0"));
    assert.equal(porMinutoZero.tipo, "cota-dia");
  });

  test("por minuto é ritmo mesmo sem RetryInfo e com 'billing' na frase", () => {
    const corpo = JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED",
      message: "You exceeded your current quota, please check your plan and billing details.",
      details: [{ "@type": "type.googleapis.com/google.rpc.QuotaFailure",
        violations: [{ quotaId: "GenerateContentInputTokensPerModelPerMinute-FreeTier", quotaValue: "250000" }] }] } });
    const f = lerFalha(429, corpo);
    assert.equal(f.tipo, "cota-minuto");
    assert.equal(f.limite, "250000 tokens por minuto");
    assert.equal(f.esperarMs, undefined);
  });

  test("o 400 'API key not valid' do Google é chave, não requisição", () => {
    assert.equal(lerFalha(400, GOOGLE_400_CHAVE).tipo, "chave");
    assert.equal(lerFalha(401, "").tipo, "chave");
    assert.equal(lerFalha(403, "{}").tipo, "chave");
  });

  test("404 de modelo é modelo; 400 só é modelo quando quem chama diz", () => {
    assert.equal(lerFalha(404, GOOGLE_404_MODELO).tipo, "modelo");
    assert.equal(lerFalha(400, "algo sobre o modelo", { ehErroDeModelo: true }).tipo, "modelo");
    assert.equal(lerFalha(400, '{"error":{"message":"Unknown name \\"x\\" at tools[0]"}}').tipo, "requisicao");
  });

  test("OpenAI sem crédito e Anthropic sem saldo são cota definitiva; 529 é sobrecarga", () => {
    assert.equal(lerFalha(429, OPENAI_429_SEM_CREDITO).tipo, "cota-dia");
    assert.equal(lerFalha(400, ANTHROPIC_400_SEM_CREDITO).tipo, "cota-dia");
    assert.equal(lerFalha(529, ANTHROPIC_529).tipo, "sobrecarga");
  });

  test("Retry-After do cabeçalho vale quando o corpo não diz", () => {
    const f = lerFalha(429, '{"error":{"message":"rate limited"}}', { retryAfter: "12" });
    assert.equal(f.tipo, "cota-minuto");
    assert.equal(f.esperarMs, 12_000);
  });

  test("corpo que não é JSON entra como frase", () => {
    const f = lerFalha(502, "<html>Bad Gateway</html>");
    assert.equal(f.tipo, "sobrecarga");
    assert.match(f.frase, /Bad Gateway/);
  });
});

describe("lerFalhaDeExcecao: o que estourou antes da resposta", () => {
  test("prazo estourado", () => {
    const e = new Error("The operation was aborted due to timeout");
    e.name = "TimeoutError";
    assert.equal(lerFalhaDeExcecao(e).tipo, "tempo");
  });

  test("'TypeError: terminated' (conexão cortada no meio) e fetch failed são rede", () => {
    assert.equal(lerFalhaDeExcecao(new TypeError("terminated")).tipo, "rede");
    const e = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
    assert.equal(lerFalhaDeExcecao(e).tipo, "rede");
    assert.equal(lerFalhaDeExcecao(new SyntaxError("Unexpected end of JSON input")).tipo, "rede");
  });

  test("defeito de código não vira 'tente de novo'", () => {
    assert.equal(lerFalhaDeExcecao(new TypeError("Cannot read properties of undefined (reading 'x')")).tipo, "requisicao");
  });
});

describe("nada de segredo em frase de erro", () => {
  test("tira chave do Google, da OpenAI e de URL", () => {
    const t = semSegredos("chave AIzaSyA1234567890abcdefghijk e sk-proj-abcdef123456 em https://x/y?key=AIzaQQQ&z=1");
    assert.equal(/AIzaSyA1234567890|sk-proj-abcdef123456|AIzaQQQ/.test(t), false);
    assert.match(t, /\?key=…/);
  });

  test("a frase da OpenAI com a chave mascarada sai sem ela", () => {
    const f = lerFalha(401, JSON.stringify({ error: { message: "Incorrect API key provided: sk-proj-AbCdEf1234567890. You can find your API key at …" } }));
    assert.equal(f.tipo, "chave");
    assert.equal(/AbCdEf1234567890/.test(f.frase), false);
  });
});

describe("resumo para o log", () => {
  test("diz status, tipo, limite e o que o provedor disse", () => {
    const r = resumirFalha(lerFalha(429, GOOGLE_429_MINUTO));
    assert.match(r, /^429 limite por minuto \(10 por minuto, plano gratuito, pediu 7s\): "You exceeded/);
    assert.match(resumirFalha(lerFalha(503, GOOGLE_503_ALTA_DEMANDA)), /^503 alta demanda no provedor: "This model/);
  });
});

describe("castigos", () => {
  test("sobrecarga põe o modelo de lado por 90 s; cota por minuto respeita o pedido", () => {
    assert.equal(tempoDeDescanso(lerFalha(503, GOOGLE_503_ALTA_DEMANDA)), 90_000);
    assert.equal(tempoDeDescanso(lerFalha(429, GOOGLE_429_MINUTO)), 7_000);
    assert.equal(tempoDeDescanso(lerFalha(429, GOOGLE_429_DIA)), 3_600_000);
  });

  test("Descansos expira sozinho e não encurta castigo maior", () => {
    let agora = 1_000;
    const d = new Descansos(() => agora);
    d.marcar("x", 10_000, "cota-dia");
    d.marcar("x", 1_000, "sobrecarga");
    assert.equal(d.consultar("x")?.tipo, "cota-dia");
    agora += 10_001;
    assert.equal(d.consultar("x"), undefined);
  });
});

describe("modelos reserva escolhidos da lista da própria chave", () => {
  // Lista no formato que lerListaDeModelos devolve (sem "models/"), com o tipo
  // de ruído que a conta do Google traz de verdade.
  const LISTA = [
    "gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.5-pro", "gemini-2.5-flash-image",
    "gemini-3.6-flash", "gemini-3.6-flash-lite", "gemini-3.6-flash-preview-09-2026", "gemini-3.6-pro-preview",
    "gemini-flash-latest", "gemini-embedding-001", "gemma-3-27b-it", "veo-3.0-generate-001",
    "gemini-2.5-flash-preview-tts",
  ];

  test("flash inteiro e estável primeiro, depois o lite; nunca o próprio principal", () => {
    assert.deepEqual(escolherModelosReserva("gemini-3.6-flash", LISTA), ["gemini-2.5-flash", "gemini-3.6-flash-lite"]);
  });

  test("não sugere imagem, voz, embedding, gemma nem apelido -latest", () => {
    const todos = escolherModelosReserva("gemini-3.6-flash", LISTA, 20);
    for (const m of todos) assert.equal(/image|tts|embedding|gemma|latest|veo/.test(m), false, m);
    assert.equal(todos.includes("gemini-3.6-flash"), false);
  });

  test("o caso real de 28/09: com 3.7 e 3.8 lotados, a reserva é a geração anterior e o lite", () => {
    const daChave = ["gemini-3.6-flash", "gemini-3.7-flash", "gemini-3.8-flash", "gemini-3.6-flash-lite", "gemini-2.5-flash", "gemini-2.5-flash-lite"];
    assert.deepEqual(escolherModelosReserva("gemini-3.6-flash", daChave), ["gemini-2.5-flash", "gemini-3.6-flash-lite"]);
  });

  test("sem geração anterior nem lite, vai para o mais novo — o menos novo primeiro", () => {
    assert.deepEqual(escolherModelosReserva("gemini-3.6-flash", ["gemini-3.8-flash", "gemini-3.7-flash"]), ["gemini-3.7-flash", "gemini-3.8-flash"]);
  });

  test("geração anterior mais próxima primeiro", () => {
    assert.deepEqual(escolherModelosReserva("gemini-3.6-flash", ["gemini-2.5-flash", "gemini-3.5-flash", "gemini-3.0-flash"], 3),
      ["gemini-3.5-flash", "gemini-3.0-flash", "gemini-2.5-flash"]);
  });

  test("principal sem versão reconhecível: flash estável do mais novo para o mais velho", () => {
    assert.deepEqual(escolherModelosReserva("meu-modelo", ["gemini-2.5-flash", "gemini-3.8-flash"]), ["gemini-3.8-flash", "gemini-2.5-flash"]);
  });

  test("estável ganha de preview mais novo: preview lota primeiro", () => {
    assert.deepEqual(
      escolherModelosReserva("gemini-3.6-flash", ["gemini-3.7-flash-preview", "gemini-2.5-flash"], 1),
      ["gemini-2.5-flash"],
    );
  });

  test("lista vazia (listagem falhou) dá lista vazia, sem inventar nome", () => {
    assert.deepEqual(escolherModelosReserva("gemini-3.6-flash", []), []);
  });
});

describe("a mensagem que a pessoa lê", () => {
  test("429 por minuto não manda ao painel de cobrança", () => {
    const t = traduzirErroHttp("gemini", 429, GOOGLE_429_MINUTO, { modelo: "gemini-3.6-flash" });
    assert.equal(/sem crédito/i.test(t), false);
    assert.match(t, /Limite de requisições/);
    assert.match(t, /10 por minuto no modelo "gemini-3\.6-flash", plano gratuito/);
    assert.match(t, /Espere alguns segundos/);
  });

  test("cota gratuita do dia diz quando volta e como não depender disso", () => {
    const t = traduzirErroHttp("gemini", 429, GOOGLE_429_DIA, { modelo: "gemini-3.6-flash" });
    assert.match(t, /cota gratuita do dia/);
    assert.match(t, /Brasília/);
    assert.match(t, /faturamento/);
  });

  test("cota zero aponta o modelo, não a espera", () => {
    assert.match(traduzirErroHttp("gemini", 429, GOOGLE_429_ZERO, { modelo: "gemini-3.6-flash" }), /limite zero/);
  });

  test("o 503 de alta demanda diz de quem é o problema, e continua 'instável'", () => {
    const t = traduzirErroHttp("gemini", 503, GOOGLE_503_ALTA_DEMANDA, { modelo: "gemini-3.6-flash" });
    assert.match(t, /instável/);
    assert.match(t, /alta demanda/);
    assert.match(t, /não é defeito do JOE/);
    assert.match(t, /gemini-3\.6-flash/);
  });

  test("chave inválida do Google (400) vira 'chave recusada'", () => {
    assert.match(traduzirErroHttp("gemini", 400, GOOGLE_400_CHAVE), /chave Gemini \(Google\) foi recusada/);
  });
});

describe("assinatura de raciocínio quando o modelo muda no meio da conversa", () => {
  const historico: Mensagem[] = [
    { role: "user", content: "como está o funil?" },
    {
      role: "assistant",
      content: [
        { type: "text", text: "Vou olhar.", assinatura: "SIG_TEXTO", assinadoPor: "gemini-3.6-flash" },
        { type: "tool_use", id: "gem_0_ler_funil", name: "ler_funil", input: {}, assinatura: "SIG_A", assinadoPor: "gemini-3.6-flash" },
      ],
    },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "gem_0_ler_funil", content: "{}" }] },
  ];
  const partes = (modelo: string) => {
    const req = montarRequisicao({ provedor: "gemini", chave: "K", modelo, prompt: "p", ferramentas: [], mensagens: historico });
    return ((req.body.contents as { parts: Record<string, unknown>[] }[])[1]).parts;
  };

  test("mesmo modelo: a assinatura verdadeira volta", () => {
    const p = partes("gemini-3.6-flash");
    assert.equal(p[0].thoughtSignature, "SIG_TEXTO");
    assert.equal(p[1].thoughtSignature, "SIG_A");
  });

  test("outro modelo: a chamada vai com a substituta documentada e o texto sem assinatura", () => {
    const p = partes("gemini-2.5-flash");
    assert.equal("thoughtSignature" in p[0], false);
    assert.equal(p[1].thoughtSignature, ASSINATURA_SUBSTITUTA);
  });

  test("histórico antigo, sem carimbo, continua como sempre foi", () => {
    const antigo: Mensagem[] = [{ role: "assistant", content: [{ type: "tool_use", id: "x", name: "ler_funil", input: {}, assinatura: "SIG" }] }];
    const req = montarRequisicao({ provedor: "gemini", chave: "K", modelo: "qualquer", prompt: "p", ferramentas: [], mensagens: antigo });
    assert.equal((req.body.contents as { parts: Record<string, unknown>[] }[])[0].parts[0].thoughtSignature, "SIG");
  });

  test("o Claude nunca recebe o carimbo (a Anthropic recusa campo desconhecido)", () => {
    const req = montarRequisicao({ provedor: "claude", chave: "K", modelo: "m", prompt: "p", ferramentas: [], mensagens: historico });
    assert.equal(JSON.stringify(req.body).includes("assinadoPor"), false);
    assert.equal(JSON.stringify(req.body).includes("assinatura"), false);
  });
});
