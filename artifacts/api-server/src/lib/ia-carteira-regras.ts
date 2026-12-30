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
// Essential 500, Pro 1.500, Scale 3.000; o Custom tem 500 (CONVERSAS_DO_PERSONALIZADO).
export const TOKENS_POR_CONVERSA = 4000;
export const CONVERSAS_DO_PERSONALIZADO = 500;
// Reformulação PME (#17): Standard sem IA, Essential 300, Pro 1.000, Scale 2.500 conversas por mês.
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

/** O pacote avulso: +250 conversas (1 milhão de tokens) por R$ 39 — grade enxuta, #37 (IA_PACOTE="1000000:3900" muda). */
export type Pacote = { tokens: number; centavos: number };
export const PACOTE_PADRAO: Pacote = { tokens: 1_000_000, centavos: 3900 };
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
  // Issue #7: o aviso sai aos 80% (restam 20% ou menos); aos 100%, esgotado.
  const nivel: Nivel = disponivel <= 0 ? "esgotado" : base > 0 && disponivel <= base * 0.2 ? "alerta" : "ok";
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
  return `As conversas de IA da sua empresa neste mês acabaram. Para continuar agora, compre +${conversasParaTexto(p.tokens)} por ${reaisDe(p.centavos)} ` +
    "(não expira), faça upgrade do plano ou conecte a IA da sua empresa. O resto do JOE continua funcionando normalmente; renova no dia 1º.";
}

// ── Issue #7: a IA inclusa, medida em conversas ────────────────────────────
/** As conversas que um tanto de tokens dá: arredondado para CIMA (o consumo nunca aparece quebrado). */
export function conversasDeTokens(tokens: number): number {
  return Math.ceil(Math.max(0, tokens || 0) / TOKENS_POR_CONVERSA);
}
/** As conversas que ainda cabem: arredondado para BAIXO (nunca promete o que não tem). */
export function conversasRestantes(tokens: number): number {
  return Math.floor(Math.max(0, tokens || 0) / TOKENS_POR_CONVERSA);
}
export function conversasParaTexto(tokens: number): string {
  const n = conversasRestantes(tokens);
  return `${n.toLocaleString("pt-BR")} ${n === 1 ? "conversa" : "conversas"}`;
}
/** A regra escrita na tela de consumo. */
export const REGRA_DA_CONVERSA = `1 conversa = ${TOKENS_POR_CONVERSA.toLocaleString("pt-BR")} tokens de IA (a média de uma pergunta com a resposta). ` +
  "Pergunta curta gasta menos que uma conversa; resposta longa, mais. O consumo aparece arredondado para cima.";
/** O teste de 14 dias do Pro: a franquia é de 100 conversas (o teste prova o valor; quem precisa de mais, assina). */
export const CONVERSAS_NO_TESTE = 100;
/** Os pacotes extras que uma empresa compra no mês, no máximo. */
export const MAX_PACOTES_NO_MES = 10;

/**
 * A cota do mês, já com as regras da #7: o teste tem no máximo 100 conversas; o teto que a gestão definiu
 * (em conversas) segura o total do mês, avulso incluso.
 */
export function cotaComTeste(cota: number, emTeste: boolean): number {
  return emTeste ? Math.min(cota, CONVERSAS_NO_TESTE * TOKENS_POR_CONVERSA) : cota;
}
/**
 * Validação da 129: de onde vem a franquia do mês, para a tela dizer (não um número solto). Vale a MAIOR entre a
 * do plano, a herdada do plano antigo e a do Custom; o Pacote de IA do Custom soma por cima; no teste, no máximo 100.
 * Os pacotes extras comprados (avulso) ficam fora: a tela os mostra à parte.
 */
export type Composicao = {
  plano: number; heranca: number; personalizado: number; pacote_custom: number;
  vale: "plano" | "heranca" | "personalizado"; teste: boolean; total: number;
};
export function composicaoDaCota(o: { plano: number; heranca?: number; personalizado?: number; pacoteCustom?: number; emTeste?: boolean }): Composicao {
  const plano = Math.max(0, Math.floor(o.plano || 0)), heranca = Math.max(0, Math.floor(o.heranca || 0));
  const personalizado = Math.max(0, Math.floor(o.personalizado || 0)), pacote = Math.max(0, Math.floor(o.pacoteCustom || 0));
  const base = Math.max(plano, heranca, personalizado);
  const vale = base === plano ? "plano" : base === heranca ? "heranca" : "personalizado";
  const total = cotaComTeste(base + pacote, !!o.emTeste);
  return { plano, heranca, personalizado, pacote_custom: pacote, vale, teste: !!o.emTeste && total < base + pacote, total };
}
/** A composição em conversas (a tela fala em conversas). */
export function composicaoEmConversas(c: Composicao): Composicao {
  const k = (t: number) => conversasRestantes(t);
  return { ...c, plano: k(c.plano), heranca: k(c.heranca), personalizado: k(c.personalizado), pacote_custom: k(c.pacote_custom), total: k(c.total) };
}
export function bateuTetoDaGestao(consumidoNoMes: number, tetoConversas: number | null | undefined): boolean {
  return tetoConversas != null && tetoConversas >= 0 && consumidoNoMes >= tetoConversas * TOKENS_POR_CONVERSA;
}
export function recadoDoTeto(teto: number): string {
  return `A gestão da sua empresa definiu um teto de ${teto.toLocaleString("pt-BR")} conversas de IA por mês, e ele foi atingido. ` +
    "Quem muda o teto é o diretor ou o gestor, em Minha IA (menu Inteligência). O resto do JOE continua funcionando.";
}

/** O recado do aviso de 90%. */
export function recadoDoAlerta(s: Situacao, p: Pacote = pacoteDeRecarga()): string {
  return `Vocês já usaram 80% das conversas de IA do mês: restam ${conversasParaTexto(s.disponivel)}. Para não parar, compre +${conversasParaTexto(p.tokens)} por ${reaisDe(p.centavos)} ` +
    "(não expira) ou faça upgrade do plano.";
}

/** Issue #33: o aviso de pacote/recarga confirmada fala em conversas (a unidade da tela), não em tokens. */
export function textoDaRecargaConfirmada(tokens: number): string {
  const n = Math.max(0, Math.round(tokens / TOKENS_POR_CONVERSA));
  return `+${n.toLocaleString("pt-BR")} ${n === 1 ? "conversa" : "conversas"} de IA na conta da empresa (não expiram).`;
}

/** Issue #33: o aviso antigo "Conecte a IA da sua empresa" é de antes da IA inclusa no plano (#7). */
export const TITULO_DO_AVISO_ANTIGO = "Conecte a IA da sua empresa";
