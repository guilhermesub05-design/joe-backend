// ───────────────────────────────────────────────────────────
// melhorias-106 — Barbearia Pro, pacote 3: o Clube de assinatura. Sem banco, para dar para testar
// (o banco mora em lib/barbearia-clube.ts).
//
// O cliente paga a mensalidade (pelo Asaas da barbearia, todo mês sozinho, ou lançada à mão) e, em dia, os
// serviços do plano saem por conta do clube na comanda: nos dias do plano e até o limite de visitas do mês.
// O barbeiro recebe a visita do clube de um de dois jeitos:
//   - a ficha fixa: um valor por visita, no repasse da comanda;
//   - o bolo do clube: uma % do que o plano rendeu no mês (as mensalidades menos as taxas), dividida pelas
//     visitas do mês. Quem corta toda semana não dá prejuízo: o bolo é do tamanho do que entrou.
// ───────────────────────────────────────────────────────────
import { CEM, lerCentavos, lerPontos, reais } from "./precificacao-regras.ts";
import { CATEGORIAS } from "./barbearia-regras.ts";
import { diaDaSemana, somarDias } from "./barbearia-agenda-regras.ts";

type Lido<T> = { ok: true; valor: T } | { ok: false; erro: string };
const campo = (o: unknown): Record<string, unknown> => (o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>) : {});
const texto = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "");

export const NOME_DA_CATEGORIA: Record<string, string> = {
  corte: "Corte", barba: "Barba", combo: "Combo", quimica: "Química", acabamento: "Acabamento", outro: "Outro",
};
const DIAS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
export type RegraDoBarbeiro = "bolo" | "ficha";
export interface PlanoDoClube {
  nome: string;
  preco: number; // centavos por mês
  categorias: string[]; // o que o plano cobre (as categorias dos serviços)
  dias: number[]; // 0 = domingo … 6 = sábado
  limiteMes: number | null; // visitas por mês; null = sem limite
  regra: RegraDoBarbeiro;
  bolo: number; // pontos: a parte da mensalidade líquida que vai para o bolo dos barbeiros
  ficha: number; // centavos por visita (a ficha fixa)
}
export const PRECO_MINIMO_DO_PLANO = 500; // o Asaas não cobra menos de R$ 5,00
export const PRECO_MAXIMO_DO_PLANO = 1_000_000; // R$ 10 mil
export const BOLO_PADRAO = 4500;

const diasDe = (v: unknown): number[] =>
  Array.isArray(v) ? [...new Set(v.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((x, y) => x - y) : [];

/** O formulário do plano. */
export function lerPlano(corpo: unknown): Lido<PlanoDoClube> {
  const o = campo(corpo);
  const nome = texto(o.nome, 60);
  if (nome.length < 2) return { ok: false, erro: "Dê um nome ao plano (ex.: Clube do corte)." };
  const preco = lerCentavos(o.preco);
  if (preco === null || Number.isNaN(preco) || preco < PRECO_MINIMO_DO_PLANO || preco > PRECO_MAXIMO_DO_PLANO) {
    return { ok: false, erro: "A mensalidade: de R$ 5,00 a R$ 10.000,00." };
  }
  const pedidas = Array.isArray(o.categorias) ? o.categorias.map(String) : [];
  const categorias = CATEGORIAS.filter((c) => pedidas.includes(c));
  if (!categorias.length) return { ok: false, erro: "Marque o que o plano cobre (corte, barba…)." };
  const dias = diasDe(o.dias);
  if (!dias.length) return { ok: false, erro: "Marque os dias em que o plano vale." };
  let limiteMes: number | null = null;
  if (o.limiteMes !== null && o.limiteMes !== undefined && String(o.limiteMes).trim() !== "") {
    const n = Number(String(o.limiteMes).trim());
    if (!Number.isInteger(n) || n < 1 || n > 62) return { ok: false, erro: "Visitas por mês: de 1 a 62 (ou em branco, sem limite)." };
    limiteMes = n;
  }
  const regra: RegraDoBarbeiro = o.regra === "ficha" ? "ficha" : "bolo";
  let bolo = 0, ficha = 0;
  if (regra === "bolo") {
    const p = lerPontos(o.bolo);
    if (p === null || Number.isNaN(p) || p < 100) return { ok: false, erro: "O bolo dos barbeiros: de 1% a 100% da mensalidade." };
    bolo = p;
  } else {
    const f = lerCentavos(o.ficha);
    if (f === null || Number.isNaN(f) || f <= 0 || f > preco) return { ok: false, erro: "A ficha por visita: maior que zero e até o valor da mensalidade." };
    ficha = f;
  }
  return { ok: true, valor: { nome, preco, categorias: [...categorias], dias, limiteMes, regra, bolo, ficha } };
}

/** O resumo do plano, como a tela mostra. */
export function resumoDoPlano(p: PlanoDoClube): string {
  const cobre = p.categorias.map((c) => (NOME_DA_CATEGORIA[c] ?? c).toLowerCase());
  const lista = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} e ${xs[xs.length - 1]}`);
  const dias = p.dias.length === 7 ? "todos os dias" : lista(p.dias.map((d) => DIAS[d]!.slice(0, 3)));
  const visitas = p.limiteMes === null ? "sem limite de visitas" : `até ${p.limiteMes} ${p.limiteMes === 1 ? "visita" : "visitas"} por mês`;
  const barbeiro = p.regra === "ficha" ? `ficha de ${reais(p.ficha)} por visita` : `bolo de ${(p.bolo / 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}% da mensalidade`;
  return `${reais(p.preco)} por mês · ${lista(cobre)} · ${dias} · ${visitas} · barbeiro: ${barbeiro}`;
}

// ── As datas: o mês e até quando a mensalidade cobre ──────────────────
export const mesDe = (data: string): string => data.slice(0, 7);
export function somarMes(data: string, n: number): string {
  const [a, m, d] = data.split("-").map(Number) as [number, number, number];
  const alvo = new Date(Date.UTC(a, m - 1 + n, 1));
  const ultimo = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth(), Math.min(d, ultimo))).toISOString().slice(0, 10);
}
export const mesAnterior = (mes: string): string => somarMes(`${mes}-01`, -1).slice(0, 7);
export const mesValido = (v: unknown): v is string => typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
export const diasDoMes = (mes: string): { de: string; ate: string } => ({ de: `${mes}-01`, ate: somarDias(somarMes(`${mes}-01`, 1), -1) });
/**
 * Até quando a mensalidade cobre: do começo (o vencimento dela, ou o dia seguinte ao que já estava pago, o que
 * for depois) até a véspera do mesmo dia no mês seguinte. Ex.: vence 10/12 → cobre até 09/01.
 */
export function pagoAteDepois(pagoAte: string | null, comeco: string): string {
  const seguinte = pagoAte ? somarDias(pagoAte, 1) : null;
  const base = seguinte && seguinte > comeco ? seguinte : comeco;
  return somarDias(somarMes(base, 1), -1);
}

// ── O assinante ───────────────────────────────────────────────────────
export type Situacao = "em_dia" | "aguardando" | "atrasado" | "cancelado";
export function situacaoDoAssinante(a: { status: string; pagoAte: string | null }, hoje: string): Situacao {
  if (a.status === "cancelado") return "cancelado";
  if (a.pagoAte === null) return "aguardando";
  return a.pagoAte >= hoje ? "em_dia" : "atrasado";
}

/** O serviço sai pelo clube? Em dia na data, no dia da semana do plano, na categoria do plano e dentro do limite do mês. */
export function cobertura(o: {
  plano: Pick<PlanoDoClube, "categorias" | "dias" | "limiteMes"> & { nome: string };
  status: string; pagoAte: string | null; data: string; categoria: string; visitasNoMes: number; quantidade?: number;
}): { coberto: boolean; motivo: string } {
  const q = Math.max(1, o.quantidade ?? 1);
  // Cancelada: o que já foi pago ainda vale (até o "pago até"); depois, não cobre mais.
  if (o.status === "cancelado" && (!o.pagoAte || o.pagoAte < o.data)) return { coberto: false, motivo: "A assinatura do clube foi cancelada." };
  if (!o.pagoAte || o.pagoAte < o.data) return { coberto: false, motivo: "A mensalidade do clube não está em dia: o serviço entra como avulso." };
  const dia = diaDaSemana(o.data);
  if (!o.plano.dias.includes(dia)) return { coberto: false, motivo: `O ${o.plano.nome} não vale ${dia === 0 || dia === 6 ? "no" : "na"} ${DIAS[dia]}: o serviço entra como avulso.` };
  if (!o.plano.categorias.includes(o.categoria)) return { coberto: false, motivo: `O ${o.plano.nome} não cobre ${(NOME_DA_CATEGORIA[o.categoria] ?? o.categoria).toLowerCase()}: o serviço entra como avulso.` };
  if (o.plano.limiteMes !== null && o.visitasNoMes + q > o.plano.limiteMes) {
    return { coberto: false, motivo: `Já foram as ${o.plano.limiteMes} ${o.plano.limiteMes === 1 ? "visita" : "visitas"} do mês do ${o.plano.nome}: o serviço entra como avulso.` };
  }
  return { coberto: true, motivo: `Coberto pelo ${o.plano.nome}.` };
}

/** O que o barbeiro recebe na comanda pela visita do clube: a ficha fixa (vezes a quantidade) ou nada agora (o bolo é no fim do mês). */
export const comissaoDoClube = (p: Pick<PlanoDoClube, "regra" | "ficha">, quantidade: number, dono: boolean): number =>
  p.regra === "ficha" && !dono ? p.ficha * Math.max(1, quantidade) : 0;

/** O fechamento do bolo de um plano num mês: o bolo, a ficha (o bolo ÷ as visitas) e o que cada barbeiro recebe. */
export function fechamentoDoBolo(receitaLiquida: number, boloPontos: number, visitas: { barbeiroId: number; barbeiro: string; quantidade?: number }[]) {
  const bolo = Math.max(0, Math.round((receitaLiquida * boloPontos) / CEM));
  const porId = new Map<number, { barbeiroId: number; barbeiro: string; visitas: number }>();
  for (const v of visitas) {
    const x = porId.get(v.barbeiroId) ?? { barbeiroId: v.barbeiroId, barbeiro: v.barbeiro, visitas: 0 };
    x.visitas += Math.max(1, v.quantidade ?? 1);
    porId.set(v.barbeiroId, x);
  }
  const total = [...porId.values()].reduce((t, x) => t + x.visitas, 0);
  const ficha = total ? Math.floor(bolo / total) : 0;
  const porBarbeiro = [...porId.values()].sort((x, y) => x.barbeiro.localeCompare(y.barbeiro, "pt-BR")).map((x) => ({ ...x, valor: x.visitas * ficha }));
  return { bolo, visitas: total, ficha, porBarbeiro, sobra: bolo - porBarbeiro.reduce((t, x) => t + x.valor, 0) };
}

// ── O WhatsApp do assinante ───────────────────────────────────────────
export const referenciaDoAssinante = (id: number): string => `joe-clube-${id}`;
export function assinanteDaReferencia(v: unknown): number | null {
  const m = typeof v === "string" ? /^joe-clube-(\d{1,10})$/.exec(v) : null;
  return m ? Number(m[1]) : null;
}
export const msgDaMensalidade = (nome: string, plano: string, valor: number, link: string) =>
  `Olá, ${nome.split(" ")[0]}! A mensalidade do ${plano} (${reais(valor)}) está aqui — Pix, boleto ou cartão: ${link}`;
