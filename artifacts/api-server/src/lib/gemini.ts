import {
  GoogleGenerativeAI,
  type GenerativeModel,
  type ModelParams,
} from "@google/generative-ai";

export const GEMINI_MODEL = "gemini-2.5-flash";

// Regra de imparcialidade aplicada a TODA resposta de IA (JOE e JOE AI).
// A plataforma existe para o USUÁRIO vender os produtos DELE — nunca para vender
// o próprio "B2B App". Injetada automaticamente em todo systemInstruction.
export const NEUTRALITY_GUARD = `IMPORTANTE — Imparcialidade e foco no cliente:
- Você trabalha para o USUÁRIO: uma empresa que usa esta plataforma de gestão comercial para vender os produtos e serviços DELA aos clientes DELA.
- Seu foco é 100% no negócio, no funil, nos leads e nas ofertas do usuário.
- NUNCA promova, recomende, elogie, venda ou faça propaganda do "B2B App" (a plataforma/CRM/ferramenta), nem de seus planos, preços ou funcionalidades como se fossem um produto a ser vendido.
- Nunca sugira que o usuário ou os leads dele contratem, assinem ou conheçam o B2B App. Se perguntarem diretamente sobre a plataforma em si, seja neutro e breve, sem qualquer argumento de venda.
- Trate os produtos e serviços do usuário como o único produto em foco, com total imparcialidade.`;

// Converte erros do Gemini em mensagens claras para o usuário final (PT-BR).
// 429/quota = limite do plano gratuito da chave; 503/overloaded = alta demanda do Google.
export function geminiUserError(err: unknown, fallback: string): { status: number; error: string } {
  const msg = err instanceof Error ? err.message : String(err);
  if (/429|quota|resource[_\s-]?exhausted/i.test(msg)) {
    return {
      status: 429,
      error:
        "Limite de uso do plano gratuito da chave Gemini (Google) atingido — não é um defeito do sistema. Aguarde alguns minutos e tente de novo, ou faça upgrade da chave em ai.google.dev.",
    };
  }
  if (/503|overloaded|high demand|unavailable|try again later/i.test(msg)) {
    return {
      status: 503,
      error:
        "O modelo de IA do Google está com alta demanda neste momento — não é um defeito do sistema. Aguarde alguns segundos e tente novamente.",
    };
  }
  return { status: 500, error: fallback };
}

let client: GoogleGenerativeAI | null = null;

export function isGeminiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY);
}

function getClient(): GoogleGenerativeAI | null {
  if (client) return client;
  const key = process.env.GEMINI_API_KEY;
  if (!key) return null;
  client = new GoogleGenerativeAI(key);
  return client;
}

// Modelo dedicado ao SUPORTE (JOE Suporte). Diferente do getModel de vendas,
// aqui a IA PODE e DEVE explicar como usar a plataforma — não se aplica a regra
// de imparcialidade (que existe para o JOE de vendas não vender o próprio B2B App).
export function getSupportModel(systemInstruction: string): GenerativeModel | null {
  const c = getClient();
  if (!c) return null;
  return c.getGenerativeModel({ model: GEMINI_MODEL, systemInstruction });
}

export function getModel(params: Omit<ModelParams, "model"> = {}): GenerativeModel | null {
  const c = getClient();
  if (!c) return null;
  // Anexa a regra de imparcialidade a qualquer systemInstruction (string) — garante
  // que JOE e toda a JOE AI foquem no produto do cliente, nunca no B2B App.
  const si = params.systemInstruction;
  const systemInstruction =
    typeof si === "string" ? `${si}\n\n${NEUTRALITY_GUARD}` : (si ?? NEUTRALITY_GUARD);
  return c.getGenerativeModel({ model: GEMINI_MODEL, ...params, systemInstruction });
}
