// ─────────────────────────────────────────────────────────────────────────────
// O relatório de valor (venda de licenças, item 5) — as regras, puras.
//
// O que o time fez no JOE num mês, contado no banco da empresa: negócios
// ganhos e quanto somaram, leads novos (e quantos chegaram sozinhos pelo site
// e pelos anúncios), reuniões analisadas pelo Copilot, propostas, reuniões
// agendadas e mensagens automáticas do funil. É o que aparece na tela de
// Planos, no aviso do fim do teste e no primeiro resumo semanal de cada mês:
// a mensalidade ao lado do que ela rendeu.
//
// HONESTIDADE NAS CONTAS
//   · "Negócios ganhos no JOE", nunca "gerados pelo JOE": quem fecha é o time.
//   · O tempo poupado é estimativa, e a tela diz as contas (minutos por item).
//   · O múltiplo compara os negócios ganhos com a mensalidade do plano — só
//     aparece quando passa de 2×, e só em plano pago (ou no teste dele).
//
// O MÊS é o de Brasília (UTC−3, sem horário de verão desde 2019).
// ─────────────────────────────────────────────────────────────────────────────

export type NumerosDoMes = {
  ganhos: number;
  valorGanho: number;
  leadsNovos: number;
  leadsDoSite: number;
  reunioesAnalisadas: number;
  propostas: number;
  reunioesAgendadas: number;
  mensagensAutomaticas: number;
};

export const NUMEROS_VAZIOS: NumerosDoMes = {
  ganhos: 0, valorGanho: 0, leadsNovos: 0, leadsDoSite: 0, reunioesAnalisadas: 0, propostas: 0, reunioesAgendadas: 0, mensagensAutomaticas: 0,
};

/** Os minutos de trabalho que cada item poupa (a estimativa, dita na tela). */
export const MINUTOS = { reuniaoAnalisada: 25, proposta: 15, mensagemAutomatica: 2 } as const;

const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const FUSO_MS = 3 * 3_600_000; // Brasília = UTC−3

/** O mês de Brasília em que o instante cai: "2026-10". */
export function chaveDoMes(agora: Date): string {
  const d = new Date(agora.getTime() - FUSO_MS);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function mesAnterior(chave: string): string {
  const [a, m] = chave.split("-").map(Number) as [number, number];
  return m === 1 ? `${a - 1}-12` : `${a}-${String(m - 1).padStart(2, "0")}`;
}

/** Do primeiro instante do mês (00:00 de Brasília) ao primeiro do mês seguinte. */
export function limitesDoMes(chave: string): { de: Date; ate: Date } {
  const [a, m] = chave.split("-").map(Number) as [number, number];
  return { de: new Date(Date.UTC(a, m - 1, 1) + FUSO_MS), ate: new Date(Date.UTC(a, m, 1) + FUSO_MS) };
}

export function rotuloDoMes(chave: string): string {
  const [a, m] = chave.split("-").map(Number) as [number, number];
  return `${MESES[m - 1]} de ${a}`;
}

/** O mês pedido na URL: "AAAA-MM", não no futuro e no máximo dois anos para trás. */
export function lerMes(v: unknown, agora: Date): string | null {
  if (v === undefined || v === null || v === "") return chaveDoMes(agora);
  const s = String(v);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) return null;
  const atual = chaveDoMes(agora);
  if (s > atual) return null;
  const [a, m] = atual.split("-").map(Number) as [number, number];
  const limite = `${a - 2}-${String(m).padStart(2, "0")}`;
  return s < limite ? null : s;
}

export function minutosPoupados(n: NumerosDoMes): number {
  return n.reunioesAnalisadas * MINUTOS.reuniaoAnalisada + n.propostas * MINUTOS.proposta + n.mensagensAutomaticas * MINUTOS.mensagemAutomatica;
}

/** Quanto mudou sobre o mês anterior, em %; sem base (mês anterior zerado), null. */
export function variacao(atual: number, anterior: number): number | null {
  if (!anterior) return null;
  return Math.round(((atual - anterior) / anterior) * 100);
}

export function reais(v: number): string {
  return `R$ ${Math.round(v).toLocaleString("pt-BR")}`;
}

const plural = (n: number, um: string, varios: string) => (n === 1 ? um : varios);

export type RelatorioDeValor = {
  mes: string;
  rotulo: string;
  rotuloAnterior: string;
  numeros: NumerosDoMes;
  anterior: NumerosDoMes;
  variacoes: { ganhos: number | null; valorGanho: number | null; leadsNovos: number | null };
  horas: number;
  multiplo: number | null;
  destaques: string[];
  vazio: boolean;
};

export function relatorioDeValor(o: { mes: string; atual: NumerosDoMes; anterior: NumerosDoMes; preco: number | null; planoNome: string }): RelatorioDeValor {
  const { atual: n, anterior: p } = o;
  const horas = Math.round(minutosPoupados(n) / 6) / 10;
  const multiplo = o.preco && o.preco > 0 && n.valorGanho > 0 ? Math.floor(n.valorGanho / o.preco) : null;
  const rotuloAnterior = rotuloDoMes(mesAnterior(o.mes));
  const vValor = variacao(n.valorGanho, p.valorGanho);
  const destaques: string[] = [];
  if (n.ganhos > 0) {
    destaques.push(`${n.ganhos} ${plural(n.ganhos, "negócio ganho", "negócios ganhos")}, somando ${reais(n.valorGanho)}${vValor !== null && vValor !== 0 ? ` (${vValor > 0 ? "+" : ""}${vValor}% sobre ${rotuloAnterior})` : ""}.`);
  }
  if (multiplo !== null && multiplo >= 2) destaques.push(`Os negócios ganhos no mês valem ${multiplo} vezes a mensalidade do ${o.planoNome}.`);
  if (horas >= 1) destaques.push(`Cerca de ${horas.toLocaleString("pt-BR")} ${horas < 2 ? "hora poupada" : "horas poupadas"} com o Copilot, as propostas e as mensagens automáticas.`);
  if (n.leadsDoSite > 0) destaques.push(`${n.leadsDoSite} dos ${n.leadsNovos} leads novos chegaram sozinhos, pelo site e pelos anúncios.`);
  const vazio = !n.ganhos && !n.leadsNovos && !n.reunioesAnalisadas && !n.propostas && !n.reunioesAgendadas && !n.mensagensAutomaticas;
  return {
    mes: o.mes, rotulo: rotuloDoMes(o.mes), rotuloAnterior, numeros: n, anterior: p,
    variacoes: { ganhos: variacao(n.ganhos, p.ganhos), valorGanho: vValor, leadsNovos: variacao(n.leadsNovos, p.leadsNovos) },
    horas, multiplo: multiplo !== null && multiplo >= 2 ? multiplo : null, destaques, vazio,
  };
}

/**
 * O primeiro resumo semanal de cada mês traz o valor do mês que acabou: a
 * janela do resumo (segunda e terça) caindo nos sete primeiros dias do mês.
 */
export function resumoComValorDoMes(agora: Date): boolean {
  const d = new Date(agora.getTime() - FUSO_MS);
  return d.getUTCDate() <= 7;
}

const escHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** O bloco do resumo semanal: o valor do mês que acabou (texto e HTML). */
export function blocoDoValor(r: RelatorioDeValor): { text: string; html: string } | null {
  if (r.vazio || !r.destaques.length) return null;
  const titulo = `O valor do JOE em ${r.rotulo}`;
  const nota = `Estimativa de tempo: ${MINUTOS.reuniaoAnalisada} min por reunião analisada, ${MINUTOS.proposta} por proposta e ${MINUTOS.mensagemAutomatica} por mensagem automática.`;
  const text = [titulo.toUpperCase(), ...r.destaques.map((d) => `• ${d}`), nota].join("\n");
  const html = `<div style="margin:16px 0 4px;padding:14px 16px;border-radius:10px;background:#f0fbfd;border:1px solid #bfe8ef">`
    + `<p style="margin:0 0 8px;font-weight:700;color:#0e7490;font-size:15px">${escHtml(titulo)}</p>`
    + `<ul style="margin:0;padding-left:18px;color:#334155;font-size:14px;line-height:1.6">${r.destaques.map((d) => `<li>${escHtml(d)}</li>`).join("")}</ul>`
    + `<p style="margin:8px 0 0;color:#64748b;font-size:12px">${escHtml(nota)}</p></div>`;
  return { text, html };
}
