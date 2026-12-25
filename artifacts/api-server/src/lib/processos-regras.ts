// ─────────────────────────────────────────────────────────────────────────────
// Um dono só para o WhatsApp — as regras, puras (o banco e a rede ficam em
// lib/processos.ts)
//
// A hospedagem sobe mais de um processo do JOE ao mesmo tempo: dois ou três a
// cada publicação, e às vezes mais de um atendendo. Cada processo abria o
// WhatsApp de todas as empresas com as MESMAS credenciais. O WhatsApp aceita
// uma conexão por aparelho: as cópias se derrubavam em revezamento ("a sessão
// foi aberta em outro processo"), o QR code nascia num processo e a tela
// perguntava o estado a outro (que dizia "conectando" para sempre), e as
// rotinas de minuto em minuto rodavam em dobro.
//
// Agora os processos de uma mesma máquina e da mesma pasta de sessões elegem,
// pelo banco, UM dono:
//
//   · só o dono abre o WhatsApp e roda as rotinas automáticas;
//   · os outros repassam para ele os pedidos da API e do tempo real (é o mesmo
//     servidor, numa porta interna só da máquina) — a tela fala sempre com
//     quem tem o WhatsApp na mão;
//   · a vez vale 30 s no banco e é renovada a cada 10 s. Quem para de renovar
//     (travou, morreu, perdeu o banco) perde a vez, e outro assume sozinho;
//   · uma versão nova (o deploy) pede a vez ao dono antigo, que fecha o
//     WhatsApp com calma, grava as conversas e passa;
//   · o dono que a hospedagem parou de usar (nenhum pedido de fora há 5 min,
//     enquanto outro processo atende) também passa a vez — antes que a
//     hospedagem o desligue por estar ocioso.
// ─────────────────────────────────────────────────────────────────────────────

export type Prazos = {
  /** A cada quanto cada processo renova a vez (o dono) ou confere quem é o dono (os outros). */
  cicloMs: number;
  /** Quanto a vez vale no banco sem ser renovada. */
  mandatoMs: number;
  /** Quanto o dono confia em si mesmo sem conseguir renovar — sempre menos que o mandato. */
  validadeMs: number;
  /** Depois de uma troca, conferir mais depressa por um tempo. */
  cicloRapidoMs: number;
  /** O dono sem nenhum pedido de fora há tanto tempo... */
  semTrafegoMs: number;
  /** ...enquanto este processo recebeu pedido de fora há tão pouco: este pede a vez. */
  comTrafegoMs: number;
  /** Um dono novo não é trocado por causa do tráfego antes disto. */
  protecaoMs: number;
  /** Um pedido de vez vale por isto; depois, é esquecido. */
  pedidoValeMs: number;
  /**
   * Quando este processo NÃO alcança o dono pela porta interna (a hospedagem
   * isola os processos), ele não tem como repassar nada: aí a vez muda mais
   * depressa para quem a hospedagem está usando — proteção e ociosidade caem
   * para este prazo.
   */
  semRepasseMs: number;
  /** Quanto o processo espera a porta interna do dono atender (conexão e teste). */
  conexaoMs: number;
  /** Depois de o dono não atender, quanto tempo até testar a porta dele de novo. */
  novoTesteMs: number;
};

export const CICLO_PADRAO_MS = 10_000;

/** Os prazos a partir do ciclo (os testes encurtam tudo de uma vez com JOE_DONO_CICLO_MS). */
export function prazosDoCiclo(cicloMs: number, extra: Partial<Prazos> = {}): Prazos {
  const c = Math.round(cicloMs);
  return {
    cicloMs: c,
    mandatoMs: 3 * c,
    validadeMs: 2 * c,
    cicloRapidoMs: Math.max(150, Math.round(c / 10)),
    semTrafegoMs: 30 * c,
    comTrafegoMs: 12 * c,
    protecaoMs: 60 * c,
    pedidoValeMs: 6 * c,
    semRepasseMs: 12 * c,
    conexaoMs: 1_500,
    novoTesteMs: 60 * c,
    ...extra,
  };
}

function numeroDoAmbiente(v: string | undefined, min: number, max: number): number | null {
  const n = Number(String(v ?? "").trim());
  if (!String(v ?? "").trim() || !Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** Os prazos de produção, ou os encurtados por variável de ambiente (só os testes usam). */
export function prazosDoAmbiente(env: Record<string, string | undefined>): Prazos {
  const ciclo = numeroDoAmbiente(env.JOE_DONO_CICLO_MS, 200, 60_000) ?? CICLO_PADRAO_MS;
  const extra: Partial<Prazos> = {};
  const sem = numeroDoAmbiente(env.JOE_DONO_SEM_TRAFEGO_MS, 1_000, 3_600_000);
  if (sem !== null) extra.semTrafegoMs = sem;
  const com = numeroDoAmbiente(env.JOE_DONO_COM_TRAFEGO_MS, 1_000, 3_600_000);
  if (com !== null) extra.comTrafegoMs = com;
  const prot = numeroDoAmbiente(env.JOE_DONO_PROTECAO_MS, 0, 3_600_000);
  if (prot !== null) extra.protecaoMs = prot;
  const semRep = numeroDoAmbiente(env.JOE_DONO_SEM_REPASSE_MS, 1_000, 3_600_000);
  if (semRep !== null) extra.semRepasseMs = semRep;
  return prazosDoCiclo(ciclo, extra);
}

/** A eleição pode ser desligada (JOE_ELEICAO=desligada): cada processo volta a cuidar de tudo, como antes. */
export function eleicaoLigada(env: Record<string, string | undefined>): boolean {
  const v = String(env.JOE_ELEICAO ?? "").trim().toLowerCase();
  return !["desligada", "desligado", "off", "0", "nao", "não", "false"].includes(v);
}

// ── Versões ──────────────────────────────────────────────────────────────────
// A versão é o instante da compilação (ISO, "2026-10-11T15:20:00.000Z"): a
// ordem do texto é a ordem do tempo. Uma versão vazia ou estranha nunca é
// "mais nova" que nada — na dúvida, ninguém pede a vez.
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
export function versaoMaisNova(minha: string | null | undefined, dele: string | null | undefined): boolean {
  const a = String(minha ?? ""), b = String(dele ?? "");
  if (!ISO.test(a)) return false;
  if (!ISO.test(b)) return true; // o dono roda uma versão sem data (antiga): a com data é mais nova
  return a > b;
}

// ── Quem é o dono, visto por um processo ─────────────────────────────────────
// As idades vêm do banco (now() - instante), em milissegundos: os relógios dos
// processos não entram na conta.
export type DonoVisto = {
  instancia: string;
  pid: number;
  host: string;
  versao: string;
  porta: number | null;
  /** Quanto falta para a vez vencer (negativo: venceu). */
  restanteMs: number;
  /** Há quanto tempo ele é o dono. */
  donoHaMs: number;
  /** Há quanto tempo ele recebeu o último pedido de fora (null: nunca). */
  externaHaMs: number | null;
  /** Há quanto tempo ele deu sinal de vida (null: não achei o registro dele). */
  vistoHaMs: number | null;
};

export type PedidoDeVez = "versao" | "trafego";

/**
 * Este processo (que não é o dono) deve pedir a vez?
 *   · "versao": ele roda uma versão mais nova — o deploy chegou;
 *   · "trafego": a hospedagem manda os pedidos para ele, não para o dono (o
 *     dono não recebe nada de fora há semTrafegoMs, e este recebeu há menos de
 *     comTrafegoMs). Nunca para trocar por uma versão mais velha, e nunca
 *     antes de o dono completar protecaoMs na vez — sem isso, dois processos
 *     com pouco tráfego trocariam de dono a cada pedido.
 */
export function motivoParaPedirAVez(p: {
  eu: { instancia: string; versao: string; externaHaMs: number | null };
  dono: DonoVisto | null;
  prazos: Prazos;
  /** Este processo não alcança o dono pela porta interna (não tem como repassar). */
  semRepasse?: boolean;
  /**
   * Pedidos de fora por minuto, nos últimos minutos, deste processo e do dono.
   * Sem repasse, a hospedagem que manda a MAIOR parte do tráfego para este
   * processo (e só o que transborda para o dono) também é motivo: quem atende
   * a maioria das telas deve ser quem tem o WhatsApp.
   */
  ritmo?: { meu: number; dono: number } | null;
  /**
   * Este processo não enxerga a pasta de sessões do dono (outro disco): pedir
   * a vez fecharia as conexões do WhatsApp sem ter como retomá-las aqui. Nunca
   * pede — nem pela versão; a vez só muda quando o dono sair.
   */
  outroDisco?: boolean;
}): PedidoDeVez | null {
  const { eu, dono, prazos } = p;
  if (!dono || dono.instancia === eu.instancia) return null;
  if (dono.restanteMs <= 0) return null; // venceu: não se pede, se pega
  if (p.outroDisco) return null;
  if (versaoMaisNova(eu.versao, dono.versao)) return "versao";
  if (versaoMaisNova(dono.versao, eu.versao)) return null;
  const euAtendo = eu.externaHaMs !== null && eu.externaHaMs <= prazos.comTrafegoMs;
  if (!euAtendo) return null;
  const protecao = p.semRepasse ? Math.min(prazos.protecaoMs, prazos.semRepasseMs) : prazos.protecaoMs;
  const semTrafego = p.semRepasse ? Math.min(prazos.semTrafegoMs, prazos.semRepasseMs) : prazos.semTrafegoMs;
  if (dono.donoHaMs < protecao) return null;
  const donoParadoHa = dono.externaHaMs === null ? dono.donoHaMs : Math.min(dono.externaHaMs, dono.donoHaMs);
  if (donoParadoHa >= semTrafego) return "trafego";
  const r = p.ritmo;
  if (p.semRepasse && r && r.meu >= RITMO_MINIMO && r.meu >= 2 * r.dono) return "trafego";
  return null;
}
/** Pedidos por minuto que contam como "a hospedagem usa este processo" (abaixo disso, é ruído). */
export const RITMO_MINIMO = 5;

/**
 * Pedidos por minuto numa janela, a partir de amostras do contador acumulado
 * ({ t: ms, n: total }). Null se a janela ainda é curta demais para dizer algo.
 */
export function pedidosPorMinuto(amostras: readonly { t: number; n: number }[], janelaMs: number, agora: number): number | null {
  const dentro = amostras.filter((a) => a.t >= agora - janelaMs);
  if (dentro.length < 2) return null;
  const a = dentro[0]!, b = dentro[dentro.length - 1]!;
  const dt = b.t - a.t;
  if (dt < janelaMs / 2) return null;
  return Math.max(0, b.n - a.n) / (dt / 60_000);
}

// ── A porta interna do dono atende? ──────────────────────────────────────────
// Nem toda hospedagem deixa um processo falar com o outro pela porta interna
// (na Hostinger, a conexão não volta). Por isso nada é repassado antes de um
// teste rápido dar certo; e um repasse que não conecta em conexaoMs desiste e
// atende ali mesmo.
export type EstadoDoRepasse = { instancia: string; estado: "testando" | "ok" | "falhou"; em: number; erro: string | null };

/** Pode repassar para este dono agora? Só com o teste dele aprovado. */
export function repasseLiberado(r: EstadoDoRepasse | null, donoInstancia: string): boolean {
  return !!r && r.instancia === donoInstancia && r.estado === "ok";
}

/** Precisa testar a porta deste dono? Nunca testada, dono novo, ou falhou há mais de novoTesteMs. */
export function precisaTestar(r: EstadoDoRepasse | null, donoInstancia: string, agora: number, prazos: Prazos): boolean {
  if (!r || r.instancia !== donoInstancia) return true;
  if (r.estado === "testando") return agora - r.em > 4 * prazos.conexaoMs; // um teste que se perdeu
  if (r.estado === "falhou") return agora - r.em >= prazos.novoTesteMs;
  return false;
}

/** O erro do teste em palavras (para a tela). */
export function motivoDaFalhaDoRepasse(codigo: string | null | undefined): string {
  switch (codigo) {
    case "TEMPO": return "a porta interna do dono não respondeu a tempo";
    case "ECONNREFUSED": return "a porta interna do dono recusou a conexão";
    case "ECONNRESET": return "a porta interna do dono derrubou a conexão";
    case "EHOSTUNREACH": case "ENETUNREACH": return "a máquina do dono não é alcançável daqui";
    case "OUTRO_DONO": return "quem respondeu na porta não é o dono";
    case "RESPOSTA": return "a porta interna respondeu, mas não o JOE";
    default: return codigo ? `falhou (${codigo})` : "falhou";
  }
}

/**
 * O dono deve passar a vez a quem pediu? Só se o pedido é recente e quem pediu
 * está vivo — passar a vez para um processo que já morreu deixaria o WhatsApp
 * sem dono até a vez vencer.
 */
export function devePassarAVez(p: {
  eu: string;
  pedidoPor: string | null;
  pedidoHaMs: number | null;
  pedinteVistoHaMs: number | null;
  prazos: Prazos;
}): boolean {
  const { eu, pedidoPor, pedidoHaMs, pedinteVistoHaMs, prazos } = p;
  if (!pedidoPor || pedidoPor === eu) return false;
  if (pedidoHaMs === null || pedidoHaMs > prazos.pedidoValeMs) return false;
  return pedinteVistoHaMs !== null && pedinteVistoHaMs <= 2 * prazos.cicloMs;
}

/**
 * O dono morreu sem largar a vez? Só se ele é desta máquina, a porta interna
 * dele recusa conexão, o processo não existe mais e ele não dá sinal de vida
 * há dois ciclos. Com as quatro coisas juntas, esperar a vez vencer (até 30 s
 * de WhatsApp parado) não protege nada.
 */
export function donoMorto(p: {
  dono: DonoVisto | null;
  meuHost: string;
  portaRecusou: boolean;
  processoExiste: boolean;
  prazos: Prazos;
}): boolean {
  const { dono, meuHost, portaRecusou, processoExiste, prazos } = p;
  if (!dono || dono.host !== meuHost || dono.restanteMs <= 0) return false;
  if (!portaRecusou || processoExiste) return false;
  return dono.vistoHaMs === null || dono.vistoHaMs > 2 * prazos.cicloMs;
}

// ── O que é repassado ao dono ────────────────────────────────────────────────
// A API e o tempo real (socket.io). As páginas, os arquivos e a saúde (o
// monitor de disponibilidade quer saber se ESTE processo responde) ficam com
// quem recebeu.
const SAUDE = /^\/api\/(healthz|health)(\/|$|\?)/;
export function caminhoDoDono(url: string | undefined | null): boolean {
  const u = String(url ?? "");
  if (SAUDE.test(u)) return false;
  return u === "/api" || u.startsWith("/api/") || u.startsWith("/api?") || u.startsWith("/socket.io/") || u === "/socket.io";
}

// ── O que só o dono consegue fazer ───────────────────────────────────────────
// Quando este processo não alcança o dono (a hospedagem isola os processos),
// os pedidos que precisam da conexão do WhatsApp na mão — mandar mensagem, ler
// as conversas da Caixa de Entrada, a mídia — não podem ser atendidos aqui.
// Eles voltam na hora com 503 e um cabeçalho que o navegador entende como
// "tente de novo": a hospedagem manda a nova tentativa para o processo livre,
// que quase sempre é o dono. Nada foi feito aqui, então repetir é seguro.
// (O estado, o conectar e o desconectar passam pelo banco: whatsapp-ponte.ts.)
const SO_DONO: Array<{ metodo: RegExp; caminho: RegExp }> = [
  { metodo: /^(GET|POST)$/, caminho: /^\/api\/whatsapp\/(send|chats|chats\/messages|chats\/send|chats\/read|contatos\/ressincronizar|media|test)(\/|\?|$)/ },
  { metodo: /^POST$/, caminho: /^\/api\/funil\/leads\/?(\?|$)/ },
  { metodo: /^POST$/, caminho: /^\/api\/funil\/leads\/\d+\/mensagem-vendedor\/?(\?|$)/ },
  { metodo: /^POST$/, caminho: /^\/api\/b2b\/disparo\/?(\?|$)/ },
  { metodo: /^POST$/, caminho: /^\/api\/meetings\/?(\?|$)/ },
  { metodo: /^PUT$/, caminho: /^\/api\/meetings\/\d+\/?(\?|$)/ },
  // Mandam pelo WhatsApp da Matriz, que só o dono tem na mão: as dicas do
  // teste ("Mandar agora") e o alerta de teste do Command Center.
  { metodo: /^POST$/, caminho: /^\/api\/admin\/testes\/lembretes\/rodar\/?(\?|$)/ },
  { metodo: /^POST$/, caminho: /^\/api\/admin\/alerta\/teste\/?(\?|$)/ },
];
export function precisaDoDono(metodo: string | undefined, url: string | undefined | null): boolean {
  const m = String(metodo ?? "GET").toUpperCase(), u = String(url ?? "");
  return SO_DONO.some((r) => r.metodo.test(m) && r.caminho.test(u));
}
export const CAB_OUTRO_PROCESSO = "x-joe-outro-processo";

// ── Cabeçalhos ───────────────────────────────────────────────────────────────
export const CAB_TOKEN = "x-joe-repassado";
export const CAB_SALTOS = "x-joe-saltos";
/** Um pedido não dá mais que dois saltos (o processo que recebeu → o dono antigo → o dono novo). */
export const SALTOS_MAX = 2;

const SALTO_A_SALTO = new Set(["connection", "keep-alive", "proxy-connection", "te", "trailer", "upgrade", "http2-settings"]);
const INTERNOS = new Set([CAB_TOKEN, CAB_SALTOS]);

/**
 * Os cabeçalhos do pedido repassado: os do navegador como vieram (o Host, o
 * X-Forwarded-For da hospedagem, os cookies), sem os de conexão, sem qualquer
 * cabeçalho interno que tenha vindo de fora, e com o token e o salto.
 * Num upgrade (WebSocket), Connection e Upgrade ficam.
 */
export function cabecalhosDoRepasse(rawHeaders: readonly string[], token: string, saltos: number, upgrade = false): string[] {
  const out: string[] = [];
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    const nome = rawHeaders[i]!, valor = rawHeaders[i + 1]!;
    const n = nome.toLowerCase();
    if (INTERNOS.has(n)) continue;
    if (SALTO_A_SALTO.has(n) && !(upgrade && (n === "connection" || n === "upgrade"))) continue;
    out.push(nome, valor);
  }
  out.push(CAB_TOKEN, token, CAB_SALTOS, String(saltos));
  return out;
}

/** Os cabeçalhos da resposta do dono: sem os de conexão (quem enquadra a resposta é este processo). */
export function cabecalhosDaResposta(rawHeaders: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    const n = rawHeaders[i]!.toLowerCase();
    if (SALTO_A_SALTO.has(n) || n === "transfer-encoding") continue;
    out.push(rawHeaders[i]!, rawHeaders[i + 1]!);
  }
  return out;
}

/** O salto que veio no pedido interno (1 se não veio ou veio estranho). */
export function saltosDoPedido(v: string | string[] | undefined): number {
  const n = Number(Array.isArray(v) ? v[0] : v);
  return Number.isInteger(n) && n >= 1 && n <= 10 ? n : 1;
}

/** O pedido tem corpo? Pelo HTTP/1.1: só com Transfer-Encoding ou Content-Length maior que zero. */
export function temCorpo(cab: { "content-length"?: string; "transfer-encoding"?: string }): boolean {
  if (cab["transfer-encoding"]) return true;
  const n = Number(cab["content-length"] ?? 0);
  return Number.isFinite(n) && n > 0;
}

/**
 * Dá para mandar de novo, numa conexão nova, se a conexão reaproveitada cair
 * antes da resposta? Só leitura sem corpo: um POST repetido poderia gravar
 * duas vezes.
 */
export function podeRepetir(metodo: string | undefined, cab: { "content-length"?: string; "transfer-encoding"?: string }): boolean {
  return ["GET", "HEAD", "OPTIONS"].includes(String(metodo ?? "").toUpperCase()) && !temCorpo(cab);
}

// ── A tela: os processos no Command Center ───────────────────────────────────
export type LinhaDoProcesso = {
  instancia: string;
  grupo: string;
  pid: number;
  host: string;
  versao: string;
  iniciadoHaMs: number;
  vistoHaMs: number;
  dono: boolean;
  donoDesdeHaMs: number | null;
  donoAteHaMs: number | null;
  externas: number;
  repassadas: number;
  recebidas: number;
  externaHaMs: number | null;
  memoriaMb: number | null;
  portaInterna: boolean;
  encerradoHaMs: number | null;
  motivo: string | null;
  /** O que o processo descobriu sobre a hospedagem (lib/processos.ts). */
  diagnostico?: { repasse?: string | null; disco?: string | null; devolvidas?: number | null } | null;
};

export type ProcessoNaTela = {
  pid: number;
  papel: "dono" | "repassa" | "parado";
  rotulo: string;
  versao: string;
  noArHaMs: number;
  vistoHaMs: number;
  /** Há quanto tempo é o dono (só para o dono). */
  donoHaMs: number | null;
  externas: number;
  repassadas: number;
  recebidas: number;
  memoriaMb: number | null;
  portaInterna: boolean;
  esteAtende: boolean;
  fim: string | null;
  /** Alcança o dono pela porta interna? ("ok", "testando", ou o motivo da falha). Null para o dono. */
  repasse: string | null;
  /** Enxerga o mesmo disco que o dono? ("o mesmo do dono", "outro disco"). Null para o dono. */
  disco: string | null;
  /** Pedidos que precisavam do dono e voltaram ao navegador para tentar de novo. */
  devolvidas: number;
};

/** Vivo: deu sinal de vida há no máximo três ciclos e não disse que foi encerrado. */
export function processoVivo(l: Pick<LinhaDoProcesso, "vistoHaMs" | "encerradoHaMs">, prazos: Prazos): boolean {
  return l.encerradoHaMs === null && l.vistoHaMs <= 3 * prazos.cicloMs;
}

const JANELA_24H = 24 * 3_600_000;

/**
 * O retrato da tela: os processos vivos do grupo de quem respondeu (o dono
 * primeiro), quantos começaram e quantos saíram nas últimas 24 h, as trocas de
 * dono e os outros lugares que rodam o JOE neste banco (o computador de alguém
 * ligado na produção, por exemplo).
 */
export function retratoDosProcessos(p: {
  linhas: readonly LinhaDoProcesso[];
  grupo: string;
  euInstancia: string;
  prazos: Prazos;
}): {
  vivos: ProcessoNaTela[];
  dono: ProcessoNaTela | null;
  comecaram24h: number;
  sairam24h: { pid: number; haMs: number; motivo: string }[];
  trocasDeDono24h: number;
  outrosLugares: { host: string; processos: number; vistoHaMs: number }[];
} {
  const { linhas, grupo, euInstancia, prazos } = p;
  const doGrupo = linhas.filter((l) => l.grupo === grupo);
  const tela = (l: LinhaDoProcesso): ProcessoNaTela => {
    const vivo = processoVivo(l, prazos);
    const papel = !vivo ? "parado" : l.dono ? "dono" : "repassa";
    return {
      pid: l.pid,
      papel,
      rotulo: papel === "dono" ? "dono do WhatsApp" : papel === "repassa" ? "repassa ao dono" : "parado",
      versao: l.versao,
      noArHaMs: l.iniciadoHaMs,
      vistoHaMs: l.vistoHaMs,
      donoHaMs: papel === "dono" ? l.donoDesdeHaMs : null,
      externas: l.externas,
      repassadas: l.repassadas,
      recebidas: l.recebidas,
      memoriaMb: l.memoriaMb,
      portaInterna: l.portaInterna,
      esteAtende: l.instancia === euInstancia,
      fim: l.motivo,
      repasse: papel === "repassa" ? (l.diagnostico?.repasse ?? null) : null,
      disco: papel === "repassa" ? (l.diagnostico?.disco ?? null) : null,
      devolvidas: Number(l.diagnostico?.devolvidas ?? 0) || 0,
    };
  };
  const vivos = doGrupo.filter((l) => processoVivo(l, prazos)).map(tela)
    .sort((a, b) => (a.papel === "dono" ? -1 : b.papel === "dono" ? 1 : a.noArHaMs - b.noArHaMs));
  const sairam24h = doGrupo
    .filter((l) => !processoVivo(l, prazos))
    .map((l) => ({ pid: l.pid, haMs: l.encerradoHaMs ?? l.vistoHaMs, motivo: l.encerradoHaMs !== null ? (l.motivo || "encerrado") : "sumiu sem avisar" }))
    .filter((s) => s.haMs <= JANELA_24H)
    .sort((a, b) => a.haMs - b.haMs);
  const outros = new Map<string, { host: string; processos: number; vistoHaMs: number }>();
  for (const l of linhas) {
    if (l.grupo === grupo || !processoVivo(l, prazos)) continue;
    const o = outros.get(l.grupo) ?? { host: l.host, processos: 0, vistoHaMs: l.vistoHaMs };
    o.processos++;
    o.vistoHaMs = Math.min(o.vistoHaMs, l.vistoHaMs);
    outros.set(l.grupo, o);
  }
  return {
    vivos,
    dono: vivos.find((v) => v.papel === "dono") ?? null,
    comecaram24h: doGrupo.filter((l) => l.iniciadoHaMs <= JANELA_24H).length,
    sairam24h,
    trocasDeDono24h: doGrupo.filter((l) => l.donoDesdeHaMs !== null && l.donoDesdeHaMs <= JANELA_24H).length,
    outrosLugares: [...outros.values()].sort((a, b) => a.vistoHaMs - b.vistoHaMs),
  };
}
