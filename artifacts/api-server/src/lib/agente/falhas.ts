// ─────────────────────────────────────────────────────────────────────────────
// Quando a IA falha: o que foi, e por quanto tempo deixar aquilo quieto
//
// Nasceu de uma linha do log do JOE local, 28/09/2026 às 13:51:09:
//
//   503 {"error":{"code":503,"message":"This model is currently experiencing
//   high demand. Spikes in demand are usually temporary. Please try again
//   later.","status":"UNAVAILABLE"}}
//
// O Google levou 23 segundos para dizer isso, e o agente desistiu ali mesmo:
// um provedor, um modelo, uma chave, nenhuma segunda tentativa. Em produção,
// na mesma hora, a chave respondeu 429 — e a tela disse "a conta está sem
// crédito". Não estava: o Google escreve "quota" e "billing" na frase até
// quando o problema é só o ritmo por minuto. O detalhe que distingue os dois
// casos vem no corpo (QuotaFailure, RetryInfo), e a gente jogava fora.
//
// Este arquivo só CLASSIFICA e LEMBRA. A ordem das tentativas é do
// revezamento.ts; o fetch é do agente.ts. Sem import nenhum, para os testes
// rodarem em milissegundos.
// ─────────────────────────────────────────────────────────────────────────────

export type TipoDeFalha =
  /** 5xx, "high demand", "overloaded". Passa sozinho — e trocar de modelo costuma resolver na hora. */
  | "sobrecarga"
  /** 429 de ritmo (por minuto). Passa em segundos. */
  | "cota-minuto"
  /** 429 de cota do dia, cota zero ou conta sem crédito. Com esta chave e este modelo, hoje não passa. */
  | "cota-dia"
  /** Chave recusada (401/403, ou o 400 "API key not valid" do Google). */
  | "chave"
  /** O nome do modelo não existe para esta chave. */
  | "modelo"
  /** Qualquer outro 4xx: defeito NOSSO. Repetir só esconde o defeito. */
  | "requisicao"
  /** Não respondeu dentro do prazo. */
  | "tempo"
  /** Nem chegou lá: DNS, conexão recusada, conexão cortada no meio. */
  | "rede";

export type Falha = {
  tipo: TipoDeFalha;
  /** HTTP. Zero quando nem houve resposta (rede, prazo). */
  status: number;
  /** O que o provedor disse, numa linha e sem segredo. Vazio quando ele não disse nada. */
  frase: string;
  /** Quanto o provedor pediu para esperar (RetryInfo do Google, cabeçalho Retry-After). */
  esperarMs?: number;
  /** "10 por minuto", "20 por dia" — só quando o provedor informa. */
  limite?: string;
  /** A cota estourada é a do plano gratuito. */
  gratuito?: boolean;
};

/** Falhas que passam sozinhas em segundos: vale esperar e tentar de novo na mesma conversa. */
export const PASSAGEIRAS: ReadonlySet<TipoDeFalha> = new Set<TipoDeFalha>(["sobrecarga", "cota-minuto", "tempo", "rede"]);

/** Falhas que não passam hoje com aquela chave ou aquele modelo. */
export const DEFINITIVAS: ReadonlySet<TipoDeFalha> = new Set<TipoDeFalha>(["chave", "modelo", "cota-dia"]);

// ── Leitura do corpo ───────────────────────────────────────────────────────

function lerJson(corpo: string): unknown {
  try {
    return JSON.parse(corpo);
  } catch {
    return null;
  }
}

/**
 * Tira da frase qualquer coisa com cara de chave.
 *
 * A frase vai para a tela e para o log, e a OpenAI, por exemplo, devolve
 * "Incorrect API key provided: sk-proj-…abcd". O Google não repete a chave,
 * mas uma regra que depende de o provedor ser educado não é regra.
 */
export function semSegredos(txt: string): string {
  return txt
    .replace(/AIza[0-9A-Za-z_-]{8,}/g, "AIza…")
    .replace(/\bsk-[0-9A-Za-z_*.-]{6,}/g, "sk-…")
    .replace(/([?&]key=)[^&\s"]+/gi, "$1…")
    .replace(/(Bearer\s+)[0-9A-Za-z._-]{8,}/g, "$1…");
}

function umaLinha(txt: string, max = 240): string {
  const t = txt.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/** "7s", "7.419497319s" — o formato do retryDelay do Google. */
export function lerDuracao(txt: unknown): number | undefined {
  const m = /^\s*(\d+(?:\.\d+)?)\s*s\s*$/.exec(String(txt ?? ""));
  return m ? Math.ceil(parseFloat(m[1]) * 1000) : undefined;
}

/** Retry-After: segundos, ou uma data HTTP. */
export function lerRetryAfter(valor: string | null | undefined, agora = Date.now()): number | undefined {
  const v = (valor ?? "").trim();
  if (!v) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(v)) return Math.ceil(parseFloat(v) * 1000);
  const quando = Date.parse(v);
  return Number.isFinite(quando) ? Math.max(0, quando - agora) : undefined;
}

/** "Please retry in 7.4s." / "retry in 850ms" — quando o provedor só diz na frase. */
function esperaNaFrase(frase: string): number | undefined {
  const m = /retry in\s+(\d+(?:\.\d+)?)\s*(ms|s)\b/i.exec(frase);
  if (!m) return undefined;
  const n = parseFloat(m[1]);
  return Math.ceil(m[2].toLowerCase() === "ms" ? n : n * 1000);
}

const CHAVE_RECUSADA =
  /API[_ ]KEY[_ ]INVALID|API key not valid|API key expired|API_KEY_SERVICE_BLOCKED|invalid[_ ]api[_ ]key|Incorrect API key|invalid x-api-key|authentication_error|reported as leaked/i;

type Detalhe = { "@type"?: string; violations?: { quotaId?: string; quotaValue?: unknown }[]; retryDelay?: unknown };

/**
 * Classifica a resposta de erro de um provedor.
 *
 * `ehErroDeModelo` vem de fora (provedores.ts já sabe reconhecer as frases de
 * "modelo não existe" dos três) para este arquivo continuar sem import.
 */
export function lerFalha(
  status: number,
  corpo: string,
  opts: { retryAfter?: string | null; ehErroDeModelo?: boolean } = {},
): Falha {
  const j = lerJson(corpo ?? "") as Record<string, unknown> | null;
  const erro = (j && typeof j === "object" ? (j.error ?? j) : null) as Record<string, unknown> | string | null;
  const mensagem = typeof erro === "string"
    ? erro
    : typeof erro?.message === "string"
      ? erro.message
      : j ? "" : String(corpo ?? "");
  const rotulo = erro && typeof erro === "object" ? String(erro.status ?? erro.type ?? erro.code ?? "") : "";
  const detalhes = (erro && typeof erro === "object" && Array.isArray(erro.details) ? erro.details : []) as Detalhe[];
  const violacao = detalhes.find((d) => /QuotaFailure/.test(String(d?.["@type"] ?? "")))?.violations?.[0];
  const quotaId = String(violacao?.quotaId ?? "");
  const valorDaCota = violacao?.quotaValue != null ? String(violacao.quotaValue) : (/\blimit:\s*(\d+)/i.exec(mensagem)?.[1]);
  const esperarMs =
    lerDuracao(detalhes.find((d) => /RetryInfo/.test(String(d?.["@type"] ?? "")))?.retryDelay) ??
    lerRetryAfter(opts.retryAfter) ??
    esperaNaFrase(mensagem);

  const frase = umaLinha(semSegredos(mensagem));
  const tudo = `${mensagem} ${rotulo} ${quotaId} ${typeof corpo === "string" ? corpo : ""}`;
  const base = { status, frase, ...(esperarMs != null ? { esperarMs } : {}) };

  if (status === 401 || status === 403 || CHAVE_RECUSADA.test(tudo)) return { tipo: "chave", ...base };

  if (status === 429 || /RESOURCE_EXHAUSTED|rate_limit_error/i.test(rotulo)) {
    const gratuito = /free[_ ]?tier/i.test(`${quotaId} ${mensagem}`);
    const porDia = /PerDay|per[_ ]day|daily/i.test(`${quotaId} ${mensagem}`);
    const porMinuto = /PerMinute|per[_ ]minute/i.test(`${quotaId} ${mensagem}`);
    const deTokens = /Tokens?/i.test(quotaId);
    const semCota = valorDaCota === "0";
    const limite = valorDaCota != null && (porDia || porMinuto || semCota)
      ? `${valorDaCota}${deTokens ? " tokens" : ""} por ${porDia ? "dia" : "minuto"}`
      : undefined;
    const extra = { ...(limite ? { limite } : {}), ...(gratuito ? { gratuito } : {}) };
    // Cota zero: o modelo não está no plano da chave. Esperar não resolve.
    if (semCota || porDia) return { tipo: "cota-dia", ...base, ...extra };
    if (porMinuto) return { tipo: "cota-minuto", ...base, ...extra };
    // Sem o detalhe do Google. "insufficient_quota" (OpenAI) e "credit" (Anthropic)
    // são conta sem saldo; espera curta pedida pelo provedor é ritmo.
    if (/insufficient_quota|credit/i.test(tudo)) return { tipo: "cota-dia", ...base, ...extra };
    if (esperarMs != null && esperarMs <= 5 * 60_000) return { tipo: "cota-minuto", ...base, ...extra };
    if (/quota|billing/i.test(tudo)) return { tipo: "cota-dia", ...base, ...extra };
    return { tipo: "cota-minuto", ...base, ...extra };
  }

  if (status === 404 || opts.ehErroDeModelo) return { tipo: "modelo", ...base };
  if (status === 408) return { tipo: "tempo", ...base };
  if (status >= 500 || /overloaded|high demand|UNAVAILABLE/i.test(rotulo + " " + mensagem)) {
    return { tipo: "sobrecarga", ...base };
  }
  // Anthropic sem saldo responde 400, não 429.
  if (/credit balance is too low|insufficient_quota/i.test(tudo)) return { tipo: "cota-dia", ...base };
  return { tipo: "requisicao", ...base };
}

/**
 * Classifica o que estourou ANTES de haver resposta: prazo, rede, corpo cortado.
 *
 * O "TypeError: terminated" que aparece nos logs de produção é deste tipo — a
 * conexão caiu no meio do corpo. Isso é rede, e rede passa.
 */
export function lerFalhaDeExcecao(err: unknown): Falha {
  const e = err as { name?: unknown; message?: unknown; cause?: { code?: unknown; message?: unknown } } | null;
  const nome = String(e?.name ?? "");
  const msg = String(e?.message ?? err ?? "");
  const causa = String(e?.cause?.code ?? e?.cause?.message ?? "");
  if (nome === "TimeoutError" || nome === "AbortError" || /UND_ERR_(HEADERS|BODY)_TIMEOUT/i.test(causa)) {
    return { tipo: "tempo", status: 0, frase: "" };
  }
  if (
    nome === "SyntaxError" ||
    /fetch failed|terminated|other side closed|socket hang up|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|ETIMEDOUT|EPIPE|UND_ERR/i.test(`${msg} ${causa}`)
  ) {
    return { tipo: "rede", status: 0, frase: umaLinha(semSegredos(causa ? `${msg} (${causa})` : msg)) };
  }
  // Exceção que não é de rede nem de prazo é defeito de código: parar e mostrar.
  return { tipo: "requisicao", status: 0, frase: umaLinha(semSegredos(msg)) };
}

// ── Castigos ───────────────────────────────────────────────────────────────

/**
 * Por quanto tempo deixar quieto o que falhou.
 *
 * Serve para a PRÓXIMA pergunta, não para esta: quem acabou de levar 503 não
 * precisa esperar outros 23 segundos para descobrir que o modelo continua
 * lotado — o revezamento põe o modelo no fim da fila até o castigo acabar.
 */
export function tempoDeDescanso(f: Falha): number {
  switch (f.tipo) {
    case "sobrecarga": return 90_000;
    case "tempo": return 60_000;
    case "rede": return 10_000;
    case "cota-minuto": return Math.min(Math.max(f.esperarMs ?? 30_000, 5_000), 5 * 60_000);
    case "cota-dia": return 60 * 60_000;
    case "chave": return 10 * 60_000;
    case "modelo": return 60 * 60_000;
    default: return 0;
  }
}

/**
 * Memória de castigos, na memória do processo.
 *
 * Não vai para o banco de propósito: é informação de minutos, e um servidor
 * que reinicia esquecendo tudo erra no máximo uma tentativa a mais.
 */
export class Descansos {
  private readonly mapa = new Map<string, { ate: number; tipo: TipoDeFalha }>();
  private readonly relogio: () => number;
  // Sem "parameter property" (constructor(private x)): o `node --test` do
  // projeto roda TypeScript em modo só-remove-tipos, que não aceita essa forma.
  constructor(relogio: () => number = Date.now) {
    this.relogio = relogio;
  }

  marcar(alvo: string, ms: number, tipo: TipoDeFalha): void {
    const ate = this.relogio() + Math.max(0, ms);
    const atual = this.mapa.get(alvo);
    if (!atual || atual.ate < ate) this.mapa.set(alvo, { ate, tipo });
    if (this.mapa.size > 500) {
      const agora = this.relogio();
      for (const [k, v] of this.mapa) if (v.ate <= agora) this.mapa.delete(k);
    }
  }

  consultar(alvo: string): { resta: number; tipo: TipoDeFalha } | undefined {
    const d = this.mapa.get(alvo);
    if (!d) return undefined;
    const resta = d.ate - this.relogio();
    if (resta <= 0) {
      this.mapa.delete(alvo);
      return undefined;
    }
    return { resta, tipo: d.tipo };
  }

  liberar(alvo: string): void {
    this.mapa.delete(alvo);
  }
}

// ── Modelos reserva ────────────────────────────────────────────────────────

function versaoDe(m: string): number {
  const v = /^gemini-(\d+(?:\.\d+)?)/.exec(m)?.[1];
  return v ? parseFloat(v) : 0;
}

/**
 * Quais modelos tentar quando o principal falha, escolhidos da lista que a
 * própria chave enxerga (nunca de uma lista fixa: nome de modelo muda, e a
 * chave de cada um enxerga coisas diferentes).
 *
 * Sobrecarga e cota do Google são POR MODELO. A reserva boa é um modelo com
 * capacidade SOBRANDO — e o diagnóstico de 28/09, com a chave de verdade,
 * mostrou onde ela está: o gemini-3.6-flash respondia, e os MAIS NOVOS
 * (3.7 e 3.8) devolviam 503 de alta demanda. Lançamento recente é o que mais
 * lota. A primeira versão desta função preferia justamente o mais novo.
 *
 * A ordem agora:
 *   1. "flash" estável de geração ANTERIOR à do principal (a mais próxima);
 *   2. "flash-lite" estável da mesma geração ou anterior;
 *   3. "flash" estável MAIS NOVO que o principal (o menos novo primeiro);
 *   4. o resto — preview, "pro" (lento e quase sem cota no plano gratuito).
 * Variantes do próprio principal (…-001, …-preview-xx) vão para o fim: dividem
 * a mesma capacidade. Principal sem versão reconhecível: vale "flash estável,
 * do mais novo para o mais velho", como antes.
 */
export function escolherModelosReserva(principal: string, lista: readonly string[], max = 2): string[] {
  const fora = /(image|tts|audio|live|embed|robotics|computer-use|native|veo|imagen|lyria|aqa|learnlm|gemma|-latest$|\bexp\b|-exp)/i;
  const vp = versaoDe(principal);
  const faixa = (m: string): number => {
    const lite = /-lite\b/.test(m);
    const flash = /-flash\b/.test(m) && !lite;
    const estavel = !/preview/i.test(m);
    const v = versaoDe(m);
    if (m.startsWith(principal) && !lite) return 9;
    if (!estavel || !(flash || lite)) return 8;
    if (!vp) return flash ? 1 : 2;
    if (flash && v < vp) return 1;
    if (lite && v <= vp) return 2;
    if (flash && v > vp) return 3;
    return 4;
  };
  // Dentro da faixa: a versão mais PRÓXIMA do principal primeiro (mais velha
  // mais nova, ou mais nova menos nova); sem versão, a mais nova.
  const distancia = (m: string): number => (vp ? Math.abs(versaoDe(m) - vp) : -versaoDe(m));
  return [...new Set(lista)]
    .filter((m) => /^gemini-\d/.test(m) && !fora.test(m) && m !== principal)
    .sort((a, b) => faixa(a) - faixa(b) || distancia(a) - distancia(b) || a.localeCompare(b))
    .slice(0, max);
}

// ── Frases curtas ──────────────────────────────────────────────────────────

export const NOME_DA_FALHA: Record<TipoDeFalha, string> = {
  sobrecarga: "alta demanda no provedor",
  "cota-minuto": "limite por minuto",
  "cota-dia": "cota esgotada",
  chave: "chave recusada",
  modelo: "modelo indisponível para a chave",
  requisicao: "requisição recusada",
  tempo: "sem resposta no prazo",
  rede: "falha de conexão",
};

/** Uma linha para o log — é o que o painel da Hostinger mostra. */
export function resumirFalha(f: Falha): string {
  const extra = [
    f.limite,
    f.gratuito ? "plano gratuito" : "",
    f.esperarMs != null ? `pediu ${Math.ceil(f.esperarMs / 1000)}s` : "",
  ].filter(Boolean).join(", ");
  const cabeca = `${f.status ? `${f.status} ` : ""}${NOME_DA_FALHA[f.tipo]}${extra ? ` (${extra})` : ""}`;
  return f.frase ? `${cabeca}: "${f.frase.slice(0, 180)}${f.frase.length > 180 ? "…" : ""}"` : cabeca;
}
