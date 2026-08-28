import { GoogleGenAI } from "@google/genai";

export const GEMINI_MODEL = "gemini-3.7-flash";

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
    // Já estava usando a reserva (cota da principal estourada hoje)?
    const onFallback = quotaExhaustedDay === today() && Boolean(fallbackKey);
    const willSwitch = Boolean(fallbackKey) && !onFallback;
    // Marca a cota da principal como esgotada no dia — próximas chamadas usam a reserva.
    markGeminiQuotaExhausted();
    return {
      status: 429,
      error: willSwitch
        ? "Limite diário da chave Gemini principal atingido — a chave reserva foi ativada automaticamente. Tente novamente."
        : onFallback
          ? "Tanto a chave Gemini principal quanto a reserva atingiram o limite diário. Aguarde a virada do dia ou faça upgrade das chaves em ai.google.dev."
          : "Limite de uso do plano gratuito da chave Gemini (Google) atingido — não é um defeito do sistema. Aguarde alguns minutos e tente de novo, ou faça upgrade da chave em ai.google.dev.",
    };
  }
  if (/503|overloaded|high demand|unavailable|try again later/i.test(msg)) {
    return {
      status: 503,
      error:
        "O modelo de IA do Google está com alta demanda neste momento — não é um defeito do sistema. Aguarde alguns segundos e tente novamente.",
    };
  }
  console.error("🚨 ERRO REAL DO GEMINI:", err);
  return { status: 500, error: fallback };
}

// ── Chaves Gemini (recurso global da plataforma) ─────────────────────────────
// A chave PRINCIPAL vem das Configurações (Configurações → IA) ou, como padrão,
// da variável de ambiente GEMINI_API_KEY. A chave RESERVA é usada automaticamente
// quando a principal atinge o limite diário de cota (429) — assim a IA continua
// funcionando até a virada do dia, quando volta a tentar a principal.
//
// Modo PROXY (apenas desenvolvimento): quando GEMINI_BASE_URL (ou o par de
// variáveis AI_INTEGRATIONS_GEMINI_*) está presente, o SDK aponta para o proxy
// de Integrações de IA da Replit — permitindo testar a IA de ponta a ponta sem
// chave real do Google. Em produção (Hostinger) essas variáveis não existem, então
// o SDK usa o endpoint padrão do Google com a chave real da empresa.
const PROXY_URL = (
  process.env.GEMINI_BASE_URL ??
  process.env.AI_INTEGRATIONS_GEMINI_BASE_URL ??
  ""
).trim();
const ENV_KEY = (
  PROXY_URL
    ? (process.env.AI_INTEGRATIONS_GEMINI_API_KEY ?? process.env.GEMINI_API_KEY ?? "")
    : (process.env.GEMINI_API_KEY ?? "")
).trim();
let primaryKey = ENV_KEY;
let fallbackKey = "";
let quotaExhaustedDay = ""; // "yyyy-mm-dd" em que a principal estourou a cota
const clients = new Map<string, GoogleGenAI>();

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

// Define as chaves em runtime (chamado no boot e ao salvar as configurações).
// `undefined` = não mexe; vazio/null na principal volta ao padrão de ambiente.
export function configureGeminiKeys(opts: { primary?: string | null; fallback?: string | null }): void {
  if (opts.primary !== undefined) {
    const next = (opts.primary ?? "").trim() || ENV_KEY;
    // Chave principal trocada/rotacionada: limpa o marcador de cota esgotada para
    // que a nova chave seja tentada imediatamente (sem esperar a virada do dia).
    if (next !== primaryKey) quotaExhaustedDay = "";
    primaryKey = next;
  }
  if (opts.fallback !== undefined) fallbackKey = (opts.fallback ?? "").trim();
}

export function hasGeminiFallback(): boolean {
  return Boolean(fallbackKey);
}

// Marca que a principal esgotou a cota de hoje — passa a usar a reserva (se houver).
export function markGeminiQuotaExhausted(): void {
  if (fallbackKey) quotaExhaustedDay = today();
}

// Chave ativa: usa a reserva quando a principal estourou a cota HOJE; na virada
// do dia o marcador é limpo e a principal volta a ser tentada.
function activeKey(): string {
  if (quotaExhaustedDay && quotaExhaustedDay !== today()) quotaExhaustedDay = "";
  if (quotaExhaustedDay === today() && fallbackKey) return fallbackKey;
  return primaryKey;
}

export function isGeminiConfigured(): boolean {
  return Boolean(primaryKey || fallbackKey);
}

function clientFor(key: string): GoogleGenAI {
  let c = clients.get(key);
  if (!c) {
    c = new GoogleGenAI({
      apiKey: key,
      // apiVersion:"" faz o SDK usar {baseUrl}/models/... (formato exigido pelo
      // proxy de Integrações de IA da Replit). Sem proxy, usa o padrão do Google.
      ...(PROXY_URL ? { httpOptions: { baseUrl: PROXY_URL, apiVersion: "" } } : {}),
    });
    clients.set(key, c);
  }
  return c;
}

// Erro em que a chave RESERVA tem chance de resolver: cota estourada (429),
// chave inválida/expirada, ou permissão negada. Nesses casos vale tentar a outra
// chave dentro da MESMA requisição. Erros de "bad request" comuns (prompt inválido)
// NÃO entram aqui para não mascarar bugs reais.
function isKeyFailure(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    /429|quota|resource[_\s-]?exhausted/i.test(msg) ||
    /api[_\s-]?key not valid|api[_\s-]?key[_\s-]?invalid|invalid api key/i.test(msg) ||
    /permission[_\s-]?denied|\b403\b/i.test(msg)
  );
}

// Ordem de tentativa das chaves: a chave ativa primeiro e, em seguida, a outra
// (reserva ou principal) — sem duplicar nem incluir vazias.
function orderedKeys(): string[] {
  const active = activeKey();
  const other = active === primaryKey ? fallbackKey : primaryKey;
  return [active, other].filter((k, i, arr) => Boolean(k) && arr.indexOf(k) === i);
}

// Executa `run` com a chave ativa e, se falhar por um problema resolvível pela
// outra chave, tenta AUTOMATICAMENTE com a chave reserva na mesma requisição.
// É isso que faz a chave reserva "simplesmente funcionar" quando a principal está
// inválida/sem cota — antes só trocava no próximo request e apenas em 429.
async function withKeyFallback<T>(run: (key: string) => Promise<T>): Promise<T> {
  const keys = orderedKeys();
  let lastErr: unknown;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    try {
      return await run(key);
    } catch (err) {
      lastErr = err;
      // Principal falhou por problema de chave e há reserva: marca o dia para que
      // os próximos requests já comecem pela reserva (evita gastar tentativa na
      // principal quebrada) até a virada do dia, quando a principal é retestada.
      if (key === primaryKey && fallbackKey && isKeyFailure(err)) {
        quotaExhaustedDay = today();
      }
      const hasAnother = i < keys.length - 1;
      if (hasAnother && isKeyFailure(err)) continue;
      throw err;
    }
  }
  throw lastErr ?? new Error("Gemini não configurado (nenhuma chave disponível).");
}

// ── Interface estável de "modelo" ────────────────────────────────────────────
// Os call sites continuam usando generateContent / startChat → sendMessage /
// sendMessageStream, e lendo result.response.text() / for await (chunk of stream)
// chunk.text(). Esta camada preserva esse contrato sobre o SDK @google/genai,
// adicionando failover transparente entre a chave principal e a reserva.
type TextResult = { response: { text: () => string } };
type StreamResult = { stream: AsyncGenerator<{ text: () => string }> };
export type HistoryContent = { role: "user" | "model"; parts: { text: string }[] };

export interface FailoverModel {
  generateContent(prompt: string): Promise<TextResult>;
  startChat(opts?: { history?: HistoryContent[] }): {
    sendMessage(message: string): Promise<TextResult>;
    sendMessageStream(message: string): Promise<StreamResult>;
  };
}

export interface ModelOptions {
  systemInstruction?: string;
  generationConfig?: {
    responseMimeType?: string;
    temperature?: number;
    maxOutputTokens?: number;
    topP?: number;
    topK?: number;
  };
}

function makeFailoverModel(config: Record<string, unknown>, modelName: string = GEMINI_MODEL): FailoverModel {
  return {
    generateContent: (prompt: string) =>
      withKeyFallback(async (key) => {
        const resp = await clientFor(key).models.generateContent({
          model: modelName, // <--- Usa o cérebro específico recebido
          contents: prompt,
          config,
        });
        return { response: { text: () => resp.text ?? "" } };
      }),
    startChat: (opts) => ({
      sendMessage: (message: string) =>
        withKeyFallback(async (key) => {
          const chat = clientFor(key).chats.create({
            model: modelName, // <--- Usa o cérebro específico recebido
            config,
            history: opts?.history ?? [],
          });
          const resp = await chat.sendMessage({ message });
          return { response: { text: () => resp.text ?? "" } };
        }),
      sendMessageStream: (message: string) =>
        withKeyFallback(async (key) => {
          const chat = clientFor(key).chats.create({
            model: modelName, // <--- Usa o cérebro específico recebido
            config,
            history: opts?.history ?? [],
          });
          const gen = await chat.sendMessageStream({ message });
          const stream = (async function* () {
            for await (const chunk of gen) {
              yield { text: () => chunk.text ?? "" };
            }
          })();
          return { stream };
        }),
    }),
  };
}

// Modelo dedicado ao SUPORTE (JOE Suporte). Diferente do getModel de vendas,
// aqui a IA PODE e DEVE explicar como usar a plataforma — não se aplica a regra
// de imparcialidade (que existe para o JOE de vendas não vender o próprio B2B App).
export function getSupportModel(systemInstruction: string): FailoverModel | null {
  if (orderedKeys().length === 0) return null;
  // O Suporte ganha um cérebro independente ("gemini-3.7-flash"), super estável!
  return makeFailoverModel({ systemInstruction }, "gemini-3.7-flash");
}

export function getModel(params: ModelOptions = {}): FailoverModel | null {
  if (orderedKeys().length === 0) return null;
  // Anexa a regra de imparcialidade a qualquer systemInstruction (string) – garante
  // que JOE e toda a JOE AI foquem no produto do cliente, nunca no B2B App.
  const si = params.systemInstruction;
  const systemInstruction =
    typeof si === "string" ? `${si}\n\n${NEUTRALITY_GUARD}` : NEUTRALITY_GUARD;
  const config: Record<string, unknown> = {
    ...(params.generationConfig ?? {}),
    systemInstruction,
  };
  return makeFailoverModel(config);
}