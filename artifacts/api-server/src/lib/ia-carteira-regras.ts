// ─────────────────────────────────────────────────────────────────────────────
// Os créditos de IA (melhorias-50) — as regras, sem banco: testam em milissegundos.
//
// A IA da plataforma (a chave do JOE) passa a ser medida em TOKENS, o que os
// provedores cobram de verdade, e não em perguntas: uma pergunta curta e a
// análise de uma reunião de uma hora custavam o mesmo "1" e não custam o mesmo.
//
//   · cada plano traz uma cota de tokens por mês (renova no dia 1º, Brasília);
//   · acabou a cota, o JOE usa o saldo AVULSO (comprado por Pix, não expira);
//   · aos 90% sai o aviso; com tudo usado, a IA para (402) e o resto do CRM
//     continua funcionando — nunca derrubar o Kanban por causa da IA;
//   · a empresa com a IA própria (a chave dela) não desconta nada.
// ─────────────────────────────────────────────────────────────────────────────
import type { Plano } from "./plano-regras";

/** A cota de tokens por mês de cada plano (o Gratuito não tem IA). */
// melhorias-54: os tokens desceram um degrau com as funcionalidades (o Standard
// tem o que o Gratuito tinha: sem IA). O Command Center muda os números.
// Issue #9: a cota é a franquia da tabela 2027 em conversas × a média de uma conversa (a tela mostra conversas):
// Essencial 500, Pro 1.500, Scale 3.000; o Personalizado tem 500 (CONVERSAS_DO_PERSONALIZADO).
export const TOKENS_POR_CONVERSA = 4000;
export const CONVERSAS_DO_PERSONALIZADO = 500;
// Reformulação PME (#17): Standard sem IA, Essencial 300, Pro 1.000, Scale 2.500 conversas por mês.
export const TOKENS_POR_PLANO: Readonly<Record<Plano, number>> = { free: 0, standard: 0, pro: 300 * TOKENS_POR_CONVERSA, business: 1000 * TOKENS_POR_CONVERSA, ultra: 2500 * TOKENS_POR_CONVERSA };

/** Os tokens EM VIGOR: os do Command Center (lib/planos-config.ts), ou o padrão. */
let tokensVigentes: Readonly<Record<Plano, number>> | null = null;
export function definirTokensVigentes(t: Readonly<Record<Plano, number>> | null): void { tokensVigentes = t; }

/**
 * IA_TOKENS_PLANOS="free=0,standard=1000000,pro=2500000" muda as cotas sem
 * publicar de novo. Valor ilegível: fica o padrão daquele plano.
 */
export function tokensPorPlano(variavel: string | undefined = process.env.IA_TOKENS_PLANOS): Record<Plano, number> {
  const r: Record<Plano, number> = { ...(tokensVigentes ?? TOKENS_POR_PLANO) };
  for (const par of String(variavel ?? "").split(",")) {
    const [k, v] = par.split("=").map((s) => s.trim());
    const n = Number(v);
    if (k && k in r && Number.isSafeInteger(n) && n >= 0) r[k as Plano] = n;
  }
  return r;
}

/** O pacote avulso: +1 milhão de tokens por R$ 30 (IA_PACOTE="1000000:3000" muda). */
export type Pacote = { tokens: number; centavos: number };
export const PACOTE_PADRAO: Pacote = { tokens: 1_000_000, centavos: 3000 };
export function pacoteDeRecarga(variavel: string | undefined = process.env.IA_PACOTE): Pacote {
  const [t, c] = String(variavel ?? "").split(":").map((s) => Number(s.trim()));
  return Number.isSafeInteger(t) && t > 0 && Number.isSafeInteger(c) && c > 0 ? { tokens: t, centavos: c } : { ...PACOTE_PADRAO };
}
export const MAX_PACOTES = 10;

/** O ciclo (AAAA-MM) de um instante, no calendário de Brasília (UTC−3). */
export function cicloDe(agora: Date = new Date()): string {
  return new Date(agora.getTime() - 3 * 3_600_000).toISOString().slice(0, 7);
}

/** O primeiro dia do próximo ciclo (AAAA-MM-DD): quando a cota do plano renova. */
export function renovaEm(agora: Date = new Date()): string {
  const [a, m] = cicloDe(agora).split("-").map(Number) as [number, number];
  return new Date(Date.UTC(a, m, 1)).toISOString().slice(0, 10);
}

/** De onde sai cada token de uma chamada: primeiro da cota do plano, depois do avulso. */
export function partilhaDoDebito(tokens: number, cota: number, usadoPlano: number, saldoAvulso: number): { doPlano: number; doAvulso: number; semSaldo: number } {
  const t = Math.max(0, Math.floor(tokens || 0));
  const restaPlano = Math.max(0, cota - usadoPlano);
  const doPlano = Math.min(t, restaPlano);
  const doAvulso = Math.min(t - doPlano, Math.max(0, saldoAvulso));
  return { doPlano, doAvulso, semSaldo: t - doPlano - doAvulso };
}

export type Nivel = "ok" | "alerta" | "esgotado";
export type Situacao = { cota: number; usadoPlano: number; restantePlano: number; saldoAvulso: number; disponivel: number; percentualPlano: number; nivel: Nivel };

/**
 * Como está a carteira. "alerta" = sobrou 10% ou menos do que a empresa tem no
 * mês (a cota do plano mais o avulso); "esgotado" = nada para gastar.
 */
export function situacao(cota: number, usadoPlano: number, saldoAvulso: number): Situacao {
  const restantePlano = Math.max(0, cota - usadoPlano);
  const avulso = Math.max(0, saldoAvulso);
  const disponivel = restantePlano + avulso;
  const percentualPlano = cota > 0 ? Math.min(100, Math.round((Math.min(usadoPlano, cota) / cota) * 1000) / 10) : 100;
  const base = cota + avulso;
  const nivel: Nivel = disponivel <= 0 ? "esgotado" : base > 0 && disponivel <= base * 0.1 ? "alerta" : "ok";
  return { cota, usadoPlano: Math.max(0, usadoPlano), restantePlano, saldoAvulso: avulso, disponivel, percentualPlano, nivel };
}

/** Tokens para gente: 2,5 mi · 820 mil · 950. */
export function tokensParaTexto(n: number): string {
  const v = Math.max(0, Math.round(n || 0));
  const br = (x: number, casas: number) => x.toLocaleString("pt-BR", { maximumFractionDigits: casas });
  if (v >= 1_000_000) return `${br(Math.floor(v / 10_000) / 100, 2)} mi`;
  if (v >= 1_000) return `${br(Math.floor(v / 1_000), 0)} mil`;
  return br(v, 0);
}

/** O que vai no campo externalReference da cobrança no Asaas (o aviso traz de volta). */
export const PREFIXO_RECARGA = "recarga_ia:";
export const referenciaDaRecarga = (id: number): string => `${PREFIXO_RECARGA}${id}`;
export function recargaDaReferencia(v: unknown): number | null {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s.startsWith(PREFIXO_RECARGA)) return null;
  const n = Number(s.slice(PREFIXO_RECARGA.length));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** Os avisos do Asaas que confirmam o dinheiro (Pix cai como RECEIVED; cartão, CONFIRMED e depois RECEIVED). */
export const EVENTOS_DE_PAGAMENTO = new Set(["PAYMENT_RECEIVED", "PAYMENT_CONFIRMED"]);

export const reaisDe = (centavos: number): string =>
  (centavos / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** O recado quando a IA para (a mesma frase na tela e no 402). */
export function recadoSemSaldo(p: Pacote = pacoteDeRecarga()): string {
  return `Os créditos de IA da sua empresa acabaram. Para continuar agora, compre +${tokensParaTexto(p.tokens)} de tokens por ${reaisDe(p.centavos)} ` +
    "(não expira) ou faça upgrade do plano. O resto do JOE continua funcionando normalmente.";
}

/** O recado do aviso de 90%. */
export function recadoDoAlerta(s: Situacao, p: Pacote = pacoteDeRecarga()): string {
  return `Restam ${tokensParaTexto(s.disponivel)} de tokens de IA neste mês. Para não parar, compre +${tokensParaTexto(p.tokens)} por ${reaisDe(p.centavos)} ` +
    "(não expira) ou faça upgrade do plano.";
}
