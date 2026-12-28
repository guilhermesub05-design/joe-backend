// Issue #12 (B10): o SLA do suporte. Regras puras, sem banco: o prazo de cada
// plano, as horas úteis (seg a sex, 9h às 18h de Brasília, fora os feriados
// nacionais) e o estado do relógio (no prazo, 80% gasto, estourado).
//
// O crítico (app fora do ar, WhatsApp parado, cobrança errada) conta em hora
// corrida em qualquer plano: é o que não espera segunda-feira.

export type ChaveSla = "starter" | "essential" | "custom" | "pro" | "scale";
export type RegraSla = { respostaH: number; resolucaoH: number; corrida: boolean };

/** Um dia útil = 9 horas úteis (das 9h às 18h). */
export const HORAS_DO_DIA = 9;
export const SLA: Readonly<Record<ChaveSla, RegraSla>> = {
  starter: { respostaH: 24, resolucaoH: 5 * HORAS_DO_DIA, corrida: false },
  essential: { respostaH: 8, resolucaoH: 3 * HORAS_DO_DIA, corrida: false },
  custom: { respostaH: 8, resolucaoH: 3 * HORAS_DO_DIA, corrida: false },
  pro: { respostaH: 4, resolucaoH: 2 * HORAS_DO_DIA, corrida: false },
  scale: { respostaH: 2, resolucaoH: 1 * HORAS_DO_DIA, corrida: false },
};
export const SLA_CRITICO: RegraSla = { respostaH: 1, resolucaoH: 8, corrida: true };
export const NOME_SLA: Readonly<Record<ChaveSla, string>> = { starter: "Starter", essential: "Essential", custom: "Custom", pro: "Pro", scale: "Scale" };

/** O plano da empresa (chave interna) vira a régua do SLA. Gratuito e teste sem plano: a do Starter. */
export function chaveSla(plano: string | null | undefined, personalizado = false): ChaveSla {
  if (personalizado) return "custom";
  switch (plano) {
    case "pro": return "essential";
    case "business": return "pro";
    case "ultra": return "scale";
    default: return "starter";
  }
}
export function regraSla(chave: ChaveSla, prioridade: string | null | undefined): RegraSla {
  return prioridade === "critica" ? SLA_CRITICO : SLA[chave];
}

// ── Feriados nacionais ──────────────────────────────────────────────────────
// 31/12 não é feriado nacional por lei, mas a operação para (revisão do #30): entra como dia não útil.
const FIXOS = ["01-01", "04-21", "05-01", "09-07", "10-12", "11-02", "11-15", "11-20", "12-25", "12-31"];
/** Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher), em UTC. */
export function pascoa(ano: number): Date {
  const a = ano % 19, b = Math.floor(ano / 100), c = ano % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31), dia = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(ano, mes - 1, dia));
}
const cacheFeriados = new Map<number, Set<string>>();
/** Os feriados nacionais do ano (AAAA-MM-DD): os fixos, 31/12 e a Sexta-feira Santa. */
export function feriadosDoAno(ano: number): Set<string> {
  const c = cacheFeriados.get(ano);
  if (c) return c;
  const s = new Set(FIXOS.map((md) => `${ano}-${md}`));
  const sexta = new Date(pascoa(ano).getTime() - 2 * 86_400_000);
  s.add(sexta.toISOString().slice(0, 10));
  cacheFeriados.set(ano, s);
  return s;
}

// ── Horas úteis ─────────────────────────────────────────────────────────────
// Brasília é UTC-3 o ano inteiro (sem horário de verão desde 2019).
const FUSO_MS = 3 * 3_600_000;
const H = 3_600_000;
const local = (d: Date) => new Date(d.getTime() - FUSO_MS); // "relógio de Brasília" lido em UTC
const deLocal = (d: Date) => new Date(d.getTime() + FUSO_MS);
export function diaUtil(dLocal: Date): boolean {
  const dow = dLocal.getUTCDay();
  if (dow === 0 || dow === 6) return false;
  return !feriadosDoAno(dLocal.getUTCFullYear()).has(dLocal.toISOString().slice(0, 10));
}
/** O começo (9h) e o fim (18h) do expediente do dia, no relógio local. */
function expediente(dLocal: Date): [number, number] {
  const base = Date.UTC(dLocal.getUTCFullYear(), dLocal.getUTCMonth(), dLocal.getUTCDate());
  return [base + 9 * H, base + 18 * H];
}

/** O instante em que se completam `horas` úteis a partir de `inicio`. */
export function somarHorasUteis(inicio: Date, horas: number): Date {
  let resta = Math.max(0, horas) * H;
  let t = local(inicio).getTime();
  for (let guarda = 0; guarda < 4000; guarda++) {
    const d = new Date(t);
    const [ab, fe] = expediente(d);
    if (diaUtil(d) && t < fe) {
      const de = Math.max(t, ab);
      if (resta <= fe - de) return deLocal(new Date(de + resta));
      resta -= fe - de;
    }
    t = ab + 15 * H; // meia-noite do dia seguinte
  }
  return deLocal(new Date(t));
}
/** Quantas horas úteis há entre `a` e `b` (0 se b ≤ a). */
export function horasUteisEntre(a: Date, b: Date): number {
  let t = local(a).getTime();
  const fim = local(b).getTime();
  let soma = 0;
  for (let guarda = 0; t < fim && guarda < 4000; guarda++) {
    const d = new Date(t);
    const [ab, fe] = expediente(d);
    if (diaUtil(d)) soma += Math.max(0, Math.min(fe, fim) - Math.max(ab, t));
    t = ab + 15 * H; // meia-noite do dia seguinte
  }
  return soma / H;
}

export function somar(inicio: Date, horas: number, corrida: boolean): Date {
  return corrida ? new Date(inicio.getTime() + horas * H) : somarHorasUteis(inicio, horas);
}
export function horasEntre(a: Date, b: Date, corrida: boolean): number {
  return corrida ? Math.max(0, (b.getTime() - a.getTime()) / H) : horasUteisEntre(a, b);
}

/** Os dois prazos de um chamado aberto em `abertura`. */
export function prazos(abertura: Date, regra: RegraSla): { responderAte: Date; resolverAte: Date } {
  return { responderAte: somar(abertura, regra.respostaH, regra.corrida), resolverAte: somar(abertura, regra.resolucaoH, regra.corrida) };
}

// ── O estado do relógio ─────────────────────────────────────────────────────
export type EstadoSla = "no_prazo" | "atencao" | "estourado" | "cumprido" | "cumprido_atrasado" | "pausado";
export const FRACAO_ATENCAO = 0.8;

/**
 * Onde está o relógio: `total` é a régua em horas (a do plano), `restante` as
 * horas (úteis ou corridas) que faltam até o prazo. Cumprido quando há `feitoEm`.
 */
export function estadoDoRelogio(o: { prazo: Date | null; total: number; corrida: boolean; agora: Date; feitoEm?: Date | null; pausado?: boolean }): { estado: EstadoSla; restanteH: number } {
  if (!o.prazo) return { estado: "no_prazo", restanteH: 0 };
  if (o.feitoEm) return { estado: o.feitoEm.getTime() <= o.prazo.getTime() ? "cumprido" : "cumprido_atrasado", restanteH: 0 };
  if (o.pausado) return { estado: "pausado", restanteH: horasEntre(o.agora, o.prazo, o.corrida) };
  if (o.agora.getTime() >= o.prazo.getTime()) return { estado: "estourado", restanteH: -horasEntre(o.prazo, o.agora, o.corrida) };
  const restanteH = horasEntre(o.agora, o.prazo, o.corrida);
  const gasto = o.total > 0 ? 1 - restanteH / o.total : 0;
  return { estado: gasto >= FRACAO_ATENCAO ? "atencao" : "no_prazo", restanteH };
}

/**
 * Os avisos que ainda faltam mandar, dado o que já saiu (chaves resp80,
 * resp100, resol80, resol100). Estourou sem ter passado pelos 80%: sai só o do
 * estouro, e os 80% ficam marcados junto.
 */
export function avisosDevidos(estadoResp: EstadoSla, estadoResol: EstadoSla, jaSaiu: Record<string, unknown>): { enviar: string[]; marcar: string[] } {
  const enviar: string[] = [], marcar: string[] = [];
  for (const [fam, est] of [["resp", estadoResp], ["resol", estadoResol]] as const) {
    if (est === "estourado" && !jaSaiu[`${fam}100`]) { enviar.push(`${fam}100`); marcar.push(`${fam}80`, `${fam}100`); }
    else if ((est === "atencao" || est === "estourado") && !jaSaiu[`${fam}80`]) { enviar.push(`${fam}80`); marcar.push(`${fam}80`); }
  }
  return { enviar, marcar };
}

// ── O resultado de cada aviso (revisão do #30) ──────────────────────────────
export type ResultadoCanal = "enviado" | "falhou" | "sem_destino";
export type EnvioDoAviso = { chave: string; em: string; whatsapp: ResultadoCanal; email: ResultadoCanal; motivoWhatsapp?: string; motivoEmail?: string; tentativa: number; desistiu?: boolean };
export const TENTATIVAS_DO_AVISO = 3;
export const ENVIOS_GUARDADOS = 10;

/**
 * Grava o que houve no envio. Saiu por algum canal: as marcas ficam. Não saiu
 * por nenhum: as marcas saem, e o checador tenta de novo na próxima volta —
 * até 3 tentativas; na terceira a marca fica e o envio é dado por perdido
 * (a fila mostra "aviso falhou").
 */
export function registrarEnvio(alertas: Record<string, unknown>, chaves: string[], r: { whatsapp: ResultadoCanal; email: ResultadoCanal; motivoWhatsapp?: string; motivoEmail?: string }, agora: Date): Record<string, unknown> {
  const out: Record<string, unknown> = { ...alertas };
  const tentativas = { ...((alertas.tentativas as Record<string, number>) ?? {}) };
  const saiu = r.whatsapp === "enviado" || r.email === "enviado";
  const chave = chaves.join("+");
  const n = (tentativas[chave] ?? 0) + 1;
  const desistiu = !saiu && n >= TENTATIVAS_DO_AVISO;
  if (saiu) delete tentativas[chave]; else tentativas[chave] = n;
  if (!saiu && !desistiu) for (const k of chaves) delete out[k];
  const envio: EnvioDoAviso = { chave, em: agora.toISOString(), whatsapp: r.whatsapp, email: r.email, tentativa: n, ...(r.motivoWhatsapp ? { motivoWhatsapp: r.motivoWhatsapp } : {}), ...(r.motivoEmail ? { motivoEmail: r.motivoEmail } : {}), ...(desistiu ? { desistiu: true } : {}) };
  out.envios = [...(((alertas.envios as EnvioDoAviso[]) ?? [])), envio].slice(-ENVIOS_GUARDADOS);
  out.tentativas = tentativas;
  return out;
}

/** "3h12 úteis", "2 dias úteis", "45 min". */
export function textoDeHoras(h: number, corrida: boolean): string {
  const abs = Math.abs(h);
  const suf = corrida ? "" : " úteis";
  if (abs < 1) return `${Math.max(1, Math.round(abs * 60))} min`;
  if (!corrida && abs >= HORAS_DO_DIA * 2) { const d = Math.round(abs / HORAS_DO_DIA); return `${d} dias${suf}`; }
  const hh = Math.floor(abs), mm = Math.round((abs - hh) * 60);
  return `${hh}h${mm ? String(mm).padStart(2, "0") : ""}${suf}`;
}

// ── Os estados do chamado ───────────────────────────────────────────────────
export const STATUS = ["aberto", "em_andamento", "aguardando_cliente", "resolvido"] as const;
export type StatusChamado = (typeof STATUS)[number];
/** Os estados de antes (#12): "respondido" esperava o cliente; "fechado" terminou. */
export function statusNovo(s: string | null | undefined): StatusChamado {
  if (s === "respondido") return "aguardando_cliente";
  if (s === "fechado") return "resolvido";
  return (STATUS as readonly string[]).includes(String(s)) ? (s as StatusChamado) : "aberto";
}
export const PRIORIDADES = ["baixa", "media", "alta", "critica"] as const;
export function prioridadeValida(p: unknown): string {
  return (PRIORIDADES as readonly string[]).includes(String(p)) ? String(p) : "media";
}
