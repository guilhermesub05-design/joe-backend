import { GoogleGenAI } from "@google/genai";
import { identidadeDaChamada } from "./marca-identidade";
import { anotarIa, registrarChavesDaPlataforma, conferirSaldoDeIa, chaveDaEmpresaNoContexto, type OrigemDaIa } from "./consumo-ia";
import { tokensDoGemini, tokensDaOpenAi, type ProvedorDeIa } from "./command-center-regras";
import { PROVEDORES, baseDoProvedor, modeloDoProvedor } from "./ia-provedores-regras";
import {
  chaveOpenAiParecePlausivel,
  contaDaChave,
  MODELO_OPENAI_PADRAO,
  MODELO_OPENROUTER_PADRAO,
  MODELO_TRANSCRICAO_PADRAO,
  MODELO_VOZ_PADRAO,
  VOZ_PADRAO,
} from "./ia-assinatura-regras";

export const GEMINI_MODEL = "gemini-3.6-flash";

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
  // Os créditos de IA da empresa acabaram (lib/ia-carteira.ts): 402 com a frase pronta.
  if (err && typeof err === "object" && (err as { iaSemSaldo?: unknown }).iaSemSaldo === true) {
    return { status: 402, error: (err as Error).message };
  }
  // melhorias-101: a empresa cliente sem a conta de IA dela (ou com ela falhando): 402 com a frase pronta.
  if (err && typeof err === "object" && (err as { iaSemConta?: unknown }).iaSemConta === true) {
    return { status: 402, error: (err as Error).message };
  }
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
  // O consumo de IA (Command Center) sabe que estas são da plataforma.
  registrarChavesDaPlataforma([primaryKey, fallbackKey]);
}

export function hasGeminiFallback(): boolean {
  return Boolean(fallbackKey);
}

/** Há alguma chave do Gemini (principal ou reserva)? Só sim ou não — o valor nunca sai daqui. */
export function temChaveGemini(): boolean {
  return Boolean(primaryKey) || Boolean(fallbackKey);
}
/** A cota da chave principal acabou hoje (e a reserva, se houver, está segurando)? */
export function cotaPrincipalGeminiEsgotadaHoje(): boolean {
  return quotaExhaustedDay === today();
}

/**
 * A chave reserva da plataforma, para o Agente JOE usar do mesmo jeito que
 * este arquivo usa. Fica só no servidor: nenhuma rota devolve o valor.
 */
/** A chave principal do Gemini da plataforma em vigor (a do ambiente ou a salva pela Matriz): a conversa ao vivo usa esta. */
export function chavePrincipalGeminiDaPlataforma(): string {
  return (primaryKey ?? "").trim();
}
export function chaveReservaGeminiDaPlataforma(): string {
  return fallbackKey;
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

/**
 * Tem IA disponível para ESTA empresa? É a pergunta que as rotas realmente
 * querem fazer: com chave própria, a empresa tem IA mesmo que a plataforma
 * esteja sem chave Gemini nenhuma.
 */
export function temIaDisponivel(chaveOpenAi?: string | null): boolean {
  return isGeminiConfigured() || chaveOpenAiParecePlausivel(chaveOpenAi);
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
async function withKeyFallback<T>(run: (key: string) => Promise<T>, modelo: string = GEMINI_MODEL): Promise<T> {
  const keys = orderedKeys();
  let lastErr: unknown;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    try {
      return await run(key);
    } catch (err) {
      lastErr = err;
      // Cada tentativa que falha conta no consumo (Command Center): é assim
      // que a luz da IA acende quando a chave principal estoura a cota.
      anotarIa({ provedor: "gemini", modelo, ok: false, erro: err });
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
  /**
   * Chave de API da própria empresa ("traga a sua assinatura"). Quando
   * presente e plausível, as chamadas de TEXTO saem por ela; o Gemini da
   * plataforma fica atrás, como rede de segurança. Vem por parâmetro, e não de
   * estado de módulo, para que a chave de uma empresa nunca atenda outra.
   */
  chaveOpenAi?: string | null;
  systemInstruction?: string;
  generationConfig?: {
    responseMimeType?: string;
    temperature?: number;
    maxOutputTokens?: number;
    topP?: number;
    topK?: number;
  };
}

// ── Provedores gratuitos de reserva (Groq, OpenRouter) ───────────────────────
// Quando o Gemini falha por QUALQUER motivo — cota das duas chaves esgotada,
// chave inválida, OU 503/alta demanda do Google (o caso que antes simplesmente
// devolvia erro na hora, sem tentar mais nada) — a requisição cai automaticamente
// pra um provedor gratuito alternativo, na MESMA chamada. O usuário recebe a
// resposta normalmente, sem perceber a troca. Ambos falam a API "OpenAI-compatible"
// (padrão do mercado), então dá pra reaproveitar o mesmo cliente HTTP pros dois.
//
// Cada provedor só entra na lista se a variável de ambiente correspondente
// estiver configurada — sem chave, é simplesmente pulado (nenhum erro).
interface OpenAiMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface FreeProvider {
  name: string;
  key: string;
  baseUrl: string;
  model: string;
  /** Para o consumo de IA (Command Center): de qual provedor e de quem é a conta. */
  provedor: ProvedorDeIa;
  origem: OrigemDaIa;
  /** Issue #38: a conta não faz transcrição nem voz (o áudio sai pela IA do JOE). */
  semAudio?: boolean;
}

// ── O texto da plataforma pela OpenRouter (melhorias-50) ─────────────────────
// Com OPENROUTER_API_KEY e OPENROUTER_MODEL no servidor (hPanel), o TEXTO da IA
// da plataforma sai pela OpenRouter, no modelo escolhido (o custo por token é
// o da OpenRouter); o Gemini vira a rede de segurança atrás dela. Sem as duas
// variáveis, nada muda. O áudio (Copilot) continua no Gemini. A chave nunca sai
// do servidor; os tokens da resposta descontam da carteira da empresa.
function provedorOpenRouterPago(): FreeProvider | null {
  const key = (process.env.OPENROUTER_API_KEY ?? "").trim();
  const model = (process.env.OPENROUTER_MODEL ?? "").trim();
  if (!key || !model || model === "openrouter/free") return null;
  return { name: "OpenRouter", key, baseUrl: (process.env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1").trim().replace(/\/+$/, ""), model, provedor: "openrouter", origem: "plataforma" };
}

async function comOpenRouterPrimeiro(msgs: () => OpenAiMessage[], opts: { temperature?: number; maxTokens?: number }, depois: () => Promise<TextResult>): Promise<TextResult> {
  const p = provedorOpenRouterPago();
  if (!p) return depois();
  try {
    const text = await callOpenAiCompatible(p, msgs(), opts);
    return { response: { text: () => text } };
  } catch (err) {
    console.error("[ia] a OpenRouter falhou, caindo no Gemini:", err instanceof Error ? err.message : err);
    return depois();
  }
}

function buildFreeProviders(): FreeProvider[] {
  const groqKey = (process.env.GROQ_API_KEY ?? "").trim();
  const openRouterKey = (process.env.OPENROUTER_API_KEY ?? "").trim();
  const providers: FreeProvider[] = [
    // Groq: o mais rápido dos gratuitos, sem cartão de crédito, ~30 req/min.
    { name: "Groq", key: groqKey, baseUrl: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile", provedor: "groq", origem: "plataforma" },
    // OpenRouter: "openrouter/free" é um roteador especial que escolhe sozinho,
    // a cada chamada, entre os modelos gratuitos disponíveis no momento —
    // evita fixar aqui um modelo específico que pode sair do ar/mudar de nome.
    { name: "OpenRouter", key: openRouterKey, baseUrl: "https://openrouter.ai/api/v1", model: "openrouter/free", provedor: "openrouter", origem: "plataforma" },
  ];
  return providers.filter((p) => Boolean(p.key));
}

export function freeFallbackProviderNames(): string[] {
  return buildFreeProviders().map((p) => p.name);
}

// ── "Traga a sua assinatura": a chave da própria empresa ─────────────────────
//
// Quando a empresa cadastra a chave de API dela, as chamadas de TEXTO daquela
// conta passam a sair na assinatura dela, e não na chave da plataforma. A
// escolha do provedor mora em ia-assinatura-regras.ts; aqui é só a execução.
//
// Reaproveita callOpenAiCompatible, escrito para os provedores gratuitos de
// reserva: a API da OpenAI é o padrão que Groq e OpenRouter imitam, então o
// mesmo cliente HTTP serve para os três. Nenhuma dependência nova.
//
// A chave NÃO vira estado de módulo, de propósito. As chaves Gemini viraram
// (ver configureGeminiKeys), e o efeito é que a última empresa a salvar define
// a chave de todas — o mesmo problema da sessão do WhatsApp. Com dinheiro do
// cliente em jogo, repetir isso seria fazer uma empresa pagar a IA das outras.
// Por isso a chave viaja como PARÂMETRO, requisição a requisição.
const OPENAI_BASE_URL = (process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").trim();
const OPENAI_MODEL = (process.env.OPENAI_MODEL ?? MODELO_OPENAI_PADRAO).trim();

const baseDaOpenRouter = () => (process.env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1").trim().replace(/\/+$/, "");

/**
 * A conta de IA da empresa. melhorias-101: a chave "sk-or-..." é a da OpenRouter (a que o cliente conecta
 * em 1 clique) e sai pela OpenRouter; a outra "sk-..." é a da OpenAI. Sem chave (null), a chamada é da
 * plataforma — que só a empresa do Master Admin usa (lib/ia-carteira.ts, conferirSaldo).
 */
function provedorDaAssinatura(chaveOpenAi?: string | null): FreeProvider | null {
  const conta = contaDaChave(chaveOpenAi);
  if (!conta) return null;
  if (conta === "openrouter") {
    return {
      name: "OpenRouter (conta do cliente)",
      key: String(chaveOpenAi).trim(),
      baseUrl: baseDaOpenRouter(),
      model: (process.env.OPENROUTER_MODEL_CLIENTE ?? "").trim() || MODELO_OPENROUTER_PADRAO,
      provedor: "openrouter",
      origem: "empresa",
    };
  }
  if (conta === "openai") {
    return {
      name: "OpenAI (assinatura do cliente)",
      key: String(chaveOpenAi).trim(),
      baseUrl: OPENAI_BASE_URL,
      model: OPENAI_MODEL,
      provedor: "openai",
      origem: "empresa",
    };
  }
  // Issue #38: a linha direta — Anthropic, Google e Meta pelo endereço compatível de cada um, no modelo
  // recomendado e testado (lib/ia-provedores-regras.ts). Sem voz nem transcrição pela chave: o áudio desses
  // sai pela IA do JOE (da franquia), não pela chave do cliente.
  const p = PROVEDORES[conta];
  return {
    name: `${p.nome} (conta do cliente)`,
    key: String(chaveOpenAi).trim(),
    baseUrl: baseDoProvedor(p),
    model: modeloDoProvedor(p),
    provedor: conta === "google" ? "gemini" : conta,
    origem: "empresa",
    semAudio: true,
  };
}

async function callOpenAiCompatible(
  provider: FreeProvider,
  messages: OpenAiMessage[],
  opts: { temperature?: number; maxTokens?: number; json?: boolean },
): Promise<string> {
  const conta = { provedor: provider.provedor, modelo: provider.model, origem: provider.origem };
  let resp: Response;
  try {
    resp = await fetch(`${provider.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${provider.key}` },
      body: JSON.stringify({
        model: provider.model,
        messages,
        ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
        ...(opts.maxTokens !== undefined ? { max_tokens: opts.maxTokens } : {}),
        ...(opts.json ? { response_format: { type: "json_object" } } : {}),
      }),
    });
  } catch (err) {
    anotarIa({ ...conta, ok: false, erro: err });
    throw err;
  }
  if (!resp.ok) {
    // O corpo do erro às vezes repete pedaços da chave ("Incorrect API key provided: sk-ab***yz"): sai daqui sem ela.
    const detail = (await resp.text().catch(() => "")).replace(/sk-[A-Za-z0-9_*.-]{3,}/g, "sk-…").slice(0, 300);
    const erro = new Error(`${provider.name}: HTTP ${resp.status} ${detail}`.trim());
    anotarIa({ ...conta, ok: false, erro: `${provider.name}: HTTP ${resp.status}` });
    throw erro;
  }
  const data = (await resp.json()) as { choices?: { message?: { content?: string } }[]; usage?: unknown };
  anotarIa({ ...conta, ok: true, tokens: tokensDaOpenAi(data.usage) });
  const text = data.choices?.[0]?.message?.content;
  if (!text) throw new Error(`${provider.name}: resposta vazia.`);
  return text;
}

function toOpenAiMessages(systemInstruction: string | undefined, history: HistoryContent[], userMessage: string): OpenAiMessage[] {
  const msgs: OpenAiMessage[] = [];
  if (systemInstruction) msgs.push({ role: "system", content: systemInstruction });
  for (const h of history) {
    msgs.push({ role: h.role === "model" ? "assistant" : "user", content: h.parts.map((p) => p.text).join("") });
  }
  msgs.push({ role: "user", content: userMessage });
  return msgs;
}

// Tenta cada provedor gratuito configurado, em ordem, até um responder. Só é
// chamada depois que o Gemini (chave principal + reserva) já falhou.
async function callFreeProviders(
  messages: OpenAiMessage[],
  opts: { temperature?: number; maxTokens?: number },
): Promise<TextResult> {
  const providers = buildFreeProviders();
  let lastErr: unknown;
  for (const provider of providers) {
    try {
      const text = await callOpenAiCompatible(provider, messages, opts);
      return { response: { text: () => text } };
    } catch (err) {
      console.error(`[ai-fallback] ${provider.name} também falhou:`, err instanceof Error ? err.message : err);
      lastErr = err;
    }
  }
  throw lastErr ?? new Error("Nenhum provedor de IA gratuito configurado.");
}

// Camada de failover de PROVEDOR (acima da de failover de CHAVE): roda `primary`
// (Gemini, já com seu próprio failover de chave por dentro) e, se falhar por
// qualquer motivo, tenta os provedores gratuitos. Se os gratuitos também
// falharem, o erro relançado é o do Gemini — as mensagens de cota/sobrecarga já
// tratadas em geminiUserError() são mais úteis pro usuário do que o erro cru de
// um provedor secundário.
async function withFreeProviderFallback<T>(primary: () => Promise<T>, fallback: () => Promise<T>): Promise<T> {
  try {
    return await primary();
  } catch (err) {
    if (buildFreeProviders().length === 0) throw err;
    console.error("[ai-fallback] Gemini indisponível, tentando provedores gratuitos:", err instanceof Error ? err.message : err);
    try {
      return await fallback();
    } catch {
      throw err;
    }
  }
}

// Tenta a assinatura do cliente e, se ela falhar por qualquer motivo, segue
// para o caminho da plataforma. `assinatura` nulo = empresa sem chave própria:
// vai direto para a plataforma, sem custo nenhum de desvio.
async function withAssinaturaPrimeiro<T>(
  assinatura: (() => Promise<T>) | null,
  plataforma: () => Promise<T>,
): Promise<T> {
  if (!assinatura) return plataforma();
  try {
    return await assinatura();
  } catch (err) {
    console.error(
      "[ia] a conta de IA da empresa falhou:",
      err instanceof Error ? err.message : err,
    );
    // melhorias-101: a empresa cliente para aqui, com a frase do que houve (sem crédito, chave recusada...);
    // só a empresa da plataforma segue para a IA da plataforma.
    await conferirSaldoDeIa({ chaveFalhou: err });
    return plataforma();
  }
}

function makeFailoverModel(
  config: Record<string, unknown>,
  modelName: string = GEMINI_MODEL,
  chaveOpenAi?: string | null,
): FailoverModel {
  // melhorias-82: a empresa com marca própria publicada dá à IA o nome do agente dela (lib/marca-identidade.ts) —
  // aqui, na fábrica, para valer no JOE de vendas (getModel) e no Suporte (getSupportModel).
  const si0 = typeof config.systemInstruction === "string" ? config.systemInstruction : undefined;
  const identidade = identidadeDaChamada();
  const systemInstruction = identidade ? (si0 ? `${si0}\n\n${identidade}` : identidade) : si0;
  // O caminho nativo do Gemini lê a instrução do próprio config: ela vai junto.
  if (identidade) config = { ...config, systemInstruction };
  const freeOpts = {
    temperature: typeof config.temperature === "number" ? config.temperature : undefined,
    maxTokens: typeof config.maxOutputTokens === "number" ? config.maxOutputTokens : undefined,
  };

  // Empresa com assinatura própria: ela vira o caminho principal, e o Gemini
  // da plataforma continua atrás como rede de segurança. Se a chave do cliente
  // expirar, ficar sem crédito ou a OpenAI cair, o CRM dele não para de
  // funcionar — só volta a gastar na sua conta até ele resolver.
  // melhorias-101: sem a chave por parâmetro, vale a da empresa da requisição (lib/ia-assinatura.ts põe no contexto).
  const assinatura = provedorDaAssinatura(chaveOpenAi ?? chaveDaEmpresaNoContexto());
  const viaAssinatura = assinatura
    ? (msgs: OpenAiMessage[]): Promise<TextResult> =>
        callOpenAiCompatible(assinatura, msgs, freeOpts).then((text) => ({ response: { text: () => text } }))
    : null;

  return {
    generateContent: (prompt: string) =>
      withAssinaturaPrimeiro(
        viaAssinatura ? () => viaAssinatura(toOpenAiMessages(systemInstruction, [], prompt)) : null,
        () => conferirSaldoDeIa().then(() => comOpenRouterPrimeiro(() => toOpenAiMessages(systemInstruction, [], prompt), freeOpts, () =>
      withFreeProviderFallback(
        () =>
          withKeyFallback(async (key) => {
            const resp = await clientFor(key).models.generateContent({
              model: modelName, // <--- Usa o cérebro específico recebido
              contents: prompt,
              config,
            });
            anotarIa({ provedor: "gemini", modelo: modelName, ok: true, tokens: tokensDoGemini(resp.usageMetadata) });
            return { response: { text: () => resp.text ?? "" } };
          }, modelName),
        () => callFreeProviders(toOpenAiMessages(systemInstruction, [], prompt), freeOpts),
      )))),
    startChat: (opts) => ({
      sendMessage: (message: string) =>
        withAssinaturaPrimeiro(
          viaAssinatura
            ? () => viaAssinatura(toOpenAiMessages(systemInstruction, opts?.history ?? [], message))
            : null,
          () => conferirSaldoDeIa().then(() => comOpenRouterPrimeiro(() => toOpenAiMessages(systemInstruction, opts?.history ?? [], message), freeOpts, () =>
        withFreeProviderFallback(
          () =>
            withKeyFallback(async (key) => {
              const chat = clientFor(key).chats.create({
                model: modelName, // <--- Usa o cérebro específico recebido
                config,
                history: opts?.history ?? [],
              });
              const resp = await chat.sendMessage({ message });
              anotarIa({ provedor: "gemini", modelo: modelName, ok: true, tokens: tokensDoGemini(resp.usageMetadata) });
              return { response: { text: () => resp.text ?? "" } };
            }, modelName),
          () => callFreeProviders(toOpenAiMessages(systemInstruction, opts?.history ?? [], message), freeOpts),
        )))),
      // OBS: sem failover de provedor gratuito no streaming (nenhum call site usa
      // isso hoje — ver grep antes de adicionar). Se algum dia usar, replicar o
      // mesmo padrão acima com um gerador que consome a API OpenAI-compatible em
      // modo stream:true.
      // Issue #38: com a conta da empresa, o "stream" sai por ela (numa resposta só) — antes o chat em stream
      // ia sempre para a IA da plataforma, mesmo com a chave do cliente conectada.
      sendMessageStream: (message: string) =>
        viaAssinatura
          ? withAssinaturaPrimeiro(
              () => viaAssinatura(toOpenAiMessages(systemInstruction, opts?.history ?? [], message)),
              () => conferirSaldoDeIa().then(() => comOpenRouterPrimeiro(() => toOpenAiMessages(systemInstruction, opts?.history ?? [], message), freeOpts, () =>
                callFreeProviders(toOpenAiMessages(systemInstruction, opts?.history ?? [], message), freeOpts))),
            ).then((r) => ({ stream: (async function* () { yield { text: () => r.response.text() }; })() }))
          :
        conferirSaldoDeIa().then(() => withKeyFallback(async (key) => {
          const chat = clientFor(key).chats.create({
            model: modelName, // <--- Usa o cérebro específico recebido
            config,
            history: opts?.history ?? [],
          });
          const gen = await chat.sendMessageStream({ message });
          const stream = (async function* () {
            let uso: unknown = null;
            for await (const chunk of gen) {
              if (chunk.usageMetadata) uso = chunk.usageMetadata;
              yield { text: () => chunk.text ?? "" };
            }
            anotarIa({ provedor: "gemini", modelo: modelName, ok: true, tokens: tokensDoGemini(uso) });
          })();
          return { stream };
        }, modelName)),
    }),
  };
}

// Modelo dedicado ao SUPORTE (JOE Suporte). Diferente do getModel de vendas,
// aqui a IA PODE e DEVE explicar como usar a plataforma — não se aplica a regra
// de imparcialidade (que existe para o JOE de vendas não vender o próprio B2B App).
export function getSupportModel(systemInstruction: string, chaveOpenAi?: string | null): FailoverModel | null {
  // A empresa com chave própria tem IA mesmo sem nenhuma chave Gemini
  // configurada na plataforma — daí o "ou" em vez do corte seco de antes.
  if (orderedKeys().length === 0 && !chaveOpenAiParecePlausivel(chaveOpenAi ?? chaveDaEmpresaNoContexto())) return null;
  // O Suporte ganha um cérebro independente, hoje no mesmo modelo do GEMINI_MODEL.
  return makeFailoverModel({ systemInstruction }, GEMINI_MODEL, chaveOpenAi);
}

export function getModel(params: ModelOptions = {}): FailoverModel | null {
  if (orderedKeys().length === 0 && !chaveOpenAiParecePlausivel(params.chaveOpenAi ?? chaveDaEmpresaNoContexto())) return null;
  // Anexa a regra de imparcialidade a qualquer systemInstruction (string) – garante
  // que JOE e toda a JOE AI foquem no produto do cliente, nunca no B2B App.
  const si = params.systemInstruction;
  const systemInstruction =
    typeof si === "string" ? `${si}\n\n${NEUTRALITY_GUARD}` : NEUTRALITY_GUARD;
  const config: Record<string, unknown> = {
    ...(params.generationConfig ?? {}),
    systemInstruction,
  };
  return makeFailoverModel(config, GEMINI_MODEL, params.chaveOpenAi);
}
// ── Geração multimodal com saída JSON (JOE Copilot) ─────────────────────────
// O FailoverModel acima só aceita prompt de TEXTO. O Copilot precisa mandar
// áudio/vídeo junto (inlineData), então esta função existe: mesma fila de
// chaves e mesmo tratamento de cota do resto do sistema, só que aceitando
// "parts" multimodais e forçando resposta em JSON.
// Fica aqui, e não na rota, para que o acesso ao modelo continue concentrado
// num lugar só — a rota cuida de vendas, este arquivo cuida de Gemini.
export type GenPart = { text: string } | { inlineData: { mimeType: string; data: string } };

export async function generateJsonFromParts(
  parts: GenPart[],
  systemInstruction: string,
  opts: {
    temperature?: number;
    maxOutputTokens?: number;
    model?: string;
    /**
     * JSON Schema da resposta (responseJsonSchema): o modelo já gera na forma
     * certa. Quem chama continua validando — o esquema reduz erro, não o elimina.
     */
    responseJsonSchema?: unknown;
  } = {},
): Promise<string> {
  // Issue #38: conta sem áudio (Anthropic, Google, Meta) não recebe áudio — esse pedido sai pela IA do JOE.
  const conta = contaParaOsPedacos(provedorDaAssinatura(chaveDaEmpresaNoContexto()), parts);
  if (conta) {
    try {
      return await pelaContaDaEmpresa(conta, parts, systemInstruction, { temperature: opts.temperature ?? 0.2, maxOutputTokens: opts.maxOutputTokens ?? 8192, json: true });
    } catch (err) {
      console.error("[ia] a conta de IA da empresa falhou:", err instanceof Error ? err.message : err);
      await conferirSaldoDeIa({ chaveFalhou: err });
    }
  }
  await conferirSaldoDeIa();
  return withKeyFallback(async (key) => {
    const resp = await clientFor(key).models.generateContent({
      model: opts.model ?? GEMINI_MODEL,
      contents: [{ role: "user", parts: parts as never }],
      config: {
        systemInstruction,
        temperature: opts.temperature ?? 0.2,
        maxOutputTokens: opts.maxOutputTokens ?? 8192,
        responseMimeType: "application/json",
        ...(opts.responseJsonSchema ? { responseJsonSchema: opts.responseJsonSchema } : {}),
      },
    });
    anotarIa({ provedor: "gemini", modelo: opts.model ?? GEMINI_MODEL, ok: true, tokens: tokensDoGemini(resp.usageMetadata) });
    return resp.text ?? "";
  }, opts.model ?? GEMINI_MODEL);
}

// Variante de texto puro do helper acima (transcrição do Copilot): mesma fila
// de chaves, mas SEM responseMimeType JSON — aqui a saída é prosa, e forçar
// JSON faria o modelo escapar a transcrição inteira dentro de uma string.
export async function generateTextFromParts(
  parts: GenPart[],
  systemInstruction: string,
  opts: { temperature?: number; maxOutputTokens?: number; model?: string } = {},
): Promise<string> {
  // Issue #38: conta sem áudio (Anthropic, Google, Meta) não recebe áudio — esse pedido sai pela IA do JOE.
  const conta = contaParaOsPedacos(provedorDaAssinatura(chaveDaEmpresaNoContexto()), parts);
  if (conta) {
    try {
      return await pelaContaDaEmpresa(conta, parts, systemInstruction, { temperature: opts.temperature ?? 0, maxOutputTokens: opts.maxOutputTokens ?? 32768, json: false });
    } catch (err) {
      console.error("[ia] a conta de IA da empresa falhou:", err instanceof Error ? err.message : err);
      await conferirSaldoDeIa({ chaveFalhou: err });
    }
  }
  await conferirSaldoDeIa();
  return withKeyFallback(async (key) => {
    const resp = await clientFor(key).models.generateContent({
      model: opts.model ?? GEMINI_MODEL,
      contents: [{ role: "user", parts: parts as never }],
      config: {
        systemInstruction,
        temperature: opts.temperature ?? 0,
        maxOutputTokens: opts.maxOutputTokens ?? 32768,
      },
    });
    anotarIa({ provedor: "gemini", modelo: opts.model ?? GEMINI_MODEL, ok: true, tokens: tokensDoGemini(resp.usageMetadata) });
    return resp.text ?? "";
  }, opts.model ?? GEMINI_MODEL);
}

// ── A conta de IA da empresa: áudio e voz (melhorias-101) ─────────────────────
// O Gemini da plataforma ouve o áudio junto com o prompt. Pela conta do cliente
// (OpenRouter ou OpenAI), o áudio passa antes pela transcrição da conta dele e a
// análise vem do texto — mesmo resultado em JSON para quem chama. Pedido só de
// áudio, sem texto (a transcrição do Copilot), devolve a transcrição direto.
const MAX_SAIDA_NA_CONTA = 16_000;
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

function contaParaOsPedacos(conta: FreeProvider | null, parts: GenPart[]): FreeProvider | null {
  if (!conta || !conta.semAudio) return conta;
  return parts.some((p) => !("text" in p)) ? null : conta;
}

async function pelaContaDaEmpresa(
  conta: FreeProvider, parts: GenPart[], systemInstruction: string,
  opts: { temperature?: number; maxOutputTokens?: number; json: boolean },
): Promise<string> {
  const pedacos: string[] = [];
  for (const p of parts) {
    if ("text" in p) pedacos.push(p.text);
    else pedacos.push(`[Transcrição do áudio]\n${await transcreverNaConta(conta, p.inlineData.mimeType, p.inlineData.data)}`);
  }
  if (!opts.json && parts.length > 0 && parts.every((p) => !("text" in p))) {
    return pedacos.map((t) => t.replace(/^\[Transcrição do áudio\]\n/, "")).join("\n\n");
  }
  const sistema = opts.json ? `${systemInstruction}\n\nResponda só com um JSON válido.` : systemInstruction;
  return callOpenAiCompatible(conta, [{ role: "system", content: sistema }, { role: "user", content: pedacos.join("\n\n") }], {
    temperature: opts.temperature,
    maxTokens: opts.maxOutputTokens !== undefined ? Math.min(opts.maxOutputTokens, MAX_SAIDA_NA_CONTA) : undefined,
    json: opts.json,
  });
}

/** O formato que a transcrição entende, pelo tipo do arquivo. */
export function formatoDoAudio(mime: string): string {
  const m = String(mime || "").toLowerCase().split(";")[0]!.trim();
  if (m.includes("webm")) return "webm";
  if (m.includes("ogg") || m.includes("opus")) return "ogg";
  if (m.includes("wav")) return "wav";
  if (m.includes("flac")) return "flac";
  if (m.includes("aac")) return "aac";
  if (m.includes("mp4") || m.includes("m4a")) return "m4a";
  return "mp3";
}

async function transcreverNaConta(conta: FreeProvider, mime: string, base64: string): Promise<string> {
  const tipo = conta.provedor === "openrouter" ? "openrouter" : "openai";
  const modelo = (process.env.TRANSCRICAO_MODELO_CLIENTE ?? "").trim() || MODELO_TRANSCRICAO_PADRAO[tipo];
  const formato = formatoDoAudio(mime);
  const bytes = Math.floor((base64.length * 3) / 4);
  if (bytes > MAX_AUDIO_BYTES) throw new Error(`${conta.name}: o áudio passa de 25 MB, o limite da transcrição.`);
  const marca = { provedor: conta.provedor, modelo, origem: conta.origem };
  let r: Response;
  try {
    if (tipo === "openrouter") {
      r = await fetch(`${conta.baseUrl}/audio/transcriptions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${conta.key}` },
        body: JSON.stringify({ model: modelo, input_audio: { data: base64, format: formato }, language: "pt" }),
        signal: AbortSignal.timeout(180_000),
      });
    } else {
      const form = new FormData();
      form.append("file", new Blob([Buffer.from(base64, "base64")], { type: mime || "audio/mpeg" }), `audio.${formato}`);
      form.append("model", modelo);
      form.append("language", "pt");
      r = await fetch(`${conta.baseUrl}/audio/transcriptions`, {
        method: "POST", headers: { Authorization: `Bearer ${conta.key}` }, body: form, signal: AbortSignal.timeout(180_000),
      });
    }
  } catch (err) {
    anotarIa({ ...marca, ok: false, erro: err });
    throw err;
  }
  if (!r.ok) {
    anotarIa({ ...marca, ok: false, erro: `${conta.name}: HTTP ${r.status}` });
    throw new Error(`${conta.name}: HTTP ${r.status} na transcrição`);
  }
  const j = (await r.json().catch(() => ({}))) as { text?: unknown; usage?: unknown };
  anotarIa({ ...marca, ok: true, tokens: tokensDaOpenAi(j.usage) });
  return typeof j.text === "string" ? j.text.trim() : "";
}

/**
 * A voz do JOE pela conta de IA da empresa (texto → mp3 em base64). null: a empresa da requisição não
 * tem conta. Falha (sem crédito, chave recusada) lança — quem chama decide a voz de reserva.
 */
export async function falarPelaContaDaEmpresa(texto: string): Promise<{ audioContent: string; mime: string } | null> {
  const conta = provedorDaAssinatura(chaveDaEmpresaNoContexto());
  if (!conta || conta.semAudio) return null;
  const tipo = conta.provedor === "openrouter" ? "openrouter" : "openai";
  const modelo = (process.env.VOZ_MODELO_CLIENTE ?? "").trim() || MODELO_VOZ_PADRAO[tipo];
  const marca = { provedor: conta.provedor, modelo, origem: conta.origem };
  let r: Response;
  try {
    r = await fetch(`${conta.baseUrl}/audio/speech`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${conta.key}` },
      body: JSON.stringify({ model: modelo, input: texto, voice: (process.env.VOZ_DO_JOE_CLIENTE ?? "").trim() || VOZ_PADRAO, response_format: "mp3" }),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (err) {
    anotarIa({ ...marca, ok: false, erro: err });
    throw err;
  }
  if (!r.ok) {
    anotarIa({ ...marca, ok: false, erro: `${conta.name}: HTTP ${r.status}` });
    throw new Error(`${conta.name}: HTTP ${r.status} na voz`);
  }
  const audio = Buffer.from(await r.arrayBuffer());
  if (!audio.length) throw new Error(`${conta.name}: a voz veio vazia.`);
  anotarIa({ ...marca, ok: true });
  return { audioContent: audio.toString("base64"), mime: "audio/mpeg" };
}
