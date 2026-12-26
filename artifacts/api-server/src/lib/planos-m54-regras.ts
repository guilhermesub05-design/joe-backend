// ─────────────────────────────────────────────────────────────────────────────
// A escada nova dos planos (melhorias-54) — a virada, sem banco
//
// Pedido do Leandro (07/11/2026): o Gratuito fica só com o Kanban e a Agenda;
// o Standard passa a ter o que o Gratuito tinha, o Pro o que o Standard tinha,
// o Business o que o Pro tinha, e o Ultra (novo, R$ 499) o que o Business
// tinha. Quem já assina mantém o que tem enquanto continuar no mesmo plano.
//
// A virada roda uma vez (lib/planos-m54.ts): lê a matriz gravada no jeito de
// antes, guarda a herança de cada assinante e grava a matriz deslocada.
// ─────────────────────────────────────────────────────────────────────────────
import { COTA_DO_RECURSO, PLANOS, RECURSOS, type Cotas, type Plano, type Recurso } from "./plano-regras.ts";

export const PLANOS_ANTES = ["free", "standard", "pro", "business"] as const;
export type PlanoAntes = (typeof PLANOS_ANTES)[number];

/** O padrão de antes (melhorias-53): o plano mínimo de cada funcionalidade. */
export const MINIMO_ANTES: Readonly<Record<Recurso, PlanoAntes>> = {
  kanban: "free", contatos: "free", team: "free", agenda: "free", caixa: "free", suporte: "free", ranking: "free",
  whatsapp: "standard", contratos: "standard", analytics_bi: "standard", copilot: "standard", dashboard: "standard",
  produtos: "standard", chat: "standard", funil: "standard", propostas: "standard", integracoes: "standard", prospeccao: "standard",
  b2bai: "pro", copilot_vivo: "pro", financeiro: "pro", governanca: "pro", marketing: "pro", cs: "pro", carteira: "pro",
  // melhorias-82: não existia antes; a virada nunca a põe em plano nenhum (planosAntes devolve vazio).
  marca_propria: "business",
  // Reformulação PME (#17): não existiam antes; como a marca própria, a virada de 2026 nunca as põe em plano.
  comissoes: "business", portais: "business", margem: "business",
};
export const COTAS_ANTES: Readonly<Record<PlanoAntes, Cotas>> = {
  free: { reunioes: 0, vendedores: 3, propostas: 0, usuarios: null },
  standard: { reunioes: 10, vendedores: 15, propostas: null, usuarios: null },
  pro: { reunioes: null, vendedores: null, propostas: null, usuarios: null },
  business: { reunioes: null, vendedores: null, propostas: null, usuarios: null },
};
export const TOKENS_ANTES: Readonly<Record<PlanoAntes, number>> = { free: 0, standard: 1_000_000, pro: 2_500_000, business: 5_000_000 };

/** O degrau de cima: o que um plano tinha passa ao seguinte. */
export const DEGRAU: Readonly<Record<PlanoAntes, Plano>> = { free: "standard", standard: "pro", pro: "business", business: "ultra" };
/** O que fica também no Gratuito. */
export const FICAM_NO_GRATUITO: readonly Recurso[] = ["kanban", "agenda"];

export type LinhaDaMatriz = { recurso: string; minimo: string; planos: string[] | null };

const ehAntes = (p: unknown): p is PlanoAntes => typeof p === "string" && (PLANOS_ANTES as readonly string[]).includes(p);

/** Os planos que tinham o recurso ANTES: a linha gravada (chave por plano ou mínimo) ou o padrão de antes. */
export function planosAntes(recurso: Recurso, linha: LinhaDaMatriz | undefined): PlanoAntes[] {
  if (recurso === "marca_propria" || recurso === "comissoes" || recurso === "portais" || recurso === "margem") return [];
  if (linha && Array.isArray(linha.planos)) return PLANOS_ANTES.filter((p) => linha.planos!.includes(p));
  const min = linha && ehAntes(linha.minimo) ? linha.minimo : MINIMO_ANTES[recurso];
  return PLANOS_ANTES.slice(PLANOS_ANTES.indexOf(min));
}

/** A linha nova: cada plano de antes vira o de cima; o Kanban e a Agenda continuam no Gratuito. */
export function planosDepois(recurso: Recurso, antes: readonly PlanoAntes[]): Plano[] {
  const s = new Set<Plano>(antes.map((p) => DEGRAU[p]));
  if (FICAM_NO_GRATUITO.includes(recurso) && antes.includes("free")) s.add("free");
  return PLANOS.filter((p) => s.has(p));
}

/**
 * O que um plano de antes abria, para a herança: as funcionalidades, as cotas
 * (zero onde a funcionalidade não estava; a medida do plano de cima onde o
 * código dizia zero e a funcionalidade estava — a mesma regra de cotasEfetivas)
 * e os tokens de IA.
 */
export function heranca(plano: PlanoAntes, linhas: ReadonlyMap<string, LinhaDaMatriz>): { recursos: Recurso[]; cotas: Cotas; tokens: number } {
  const recursos = (Object.keys(RECURSOS) as Recurso[]).filter((r) => planosAntes(r, linhas.get(r)).includes(plano));
  const cotas: Cotas = { ...COTAS_ANTES[plano] };
  for (const item of Object.keys(COTA_DO_RECURSO) as (keyof Cotas)[]) {
    const r = COTA_DO_RECURSO[item]!;
    if (!recursos.includes(r)) { cotas[item] = 0; continue; }
    if (cotas[item] !== 0) continue;
    const acima = PLANOS_ANTES.slice(PLANOS_ANTES.indexOf(plano) + 1).find((q) => COTAS_ANTES[q][item] !== 0);
    cotas[item] = acima ? COTAS_ANTES[acima][item] : null;
  }
  return { recursos, cotas, tokens: TOKENS_ANTES[plano] };
}

/** Quem herda: o plano contratado pago de antes (Standard, Pro, Business). */
export function planoQueHerda(contratado: unknown): Exclude<PlanoAntes, "free"> | null {
  return contratado === "standard" || contratado === "pro" || contratado === "business" ? contratado : null;
}
