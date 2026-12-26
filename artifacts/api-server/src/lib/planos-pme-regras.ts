// ───────────────────────────────────────────────────────────
// A reformulação PME dos planos (#17, 26/12/2026) — a virada, sem banco.
//
// Standard R$ 99, Essential R$ 297, Pro R$ 497, Scale R$ 897. Módulos desceram
// de plano (Contratos e Copilot saem do Essential; Financeiro, Marketing e CS
// mudam de lugar) e os limites de usuários baixaram (5/10/20 → 3/8/15). A rede
// de segurança, para quando houver assinante: quem já paga um plano mantém o
// que ele abria (a herança, o mesmo mecanismo da melhorias-54) enquanto
// continuar nele, e passa ao preço novo (menor) na próxima cobrança.
// ───────────────────────────────────────────────────────────
import { COTA_DO_RECURSO, PLANOS, RECURSOS, type Cotas, type Plano, type Recurso } from "./plano-regras.ts";
import type { Herdado } from "./licenca-sob-medida.ts";

/** O mínimo de cada funcionalidade na tabela 2027 (antes desta virada). */
export const MINIMO_2027: Readonly<Partial<Record<Recurso, Plano | null>>> = {
  kanban: "free", agenda: "free", contatos: "standard", team: "standard", caixa: "standard", suporte: "standard", ranking: "standard",
  whatsapp: "pro", contratos: "pro", analytics_bi: "pro", copilot: "pro", dashboard: "pro", produtos: "pro", chat: "pro", funil: "pro",
  propostas: "pro", integracoes: "pro", prospeccao: "pro",
  b2bai: "business", copilot_vivo: "business", financeiro: "business", governanca: "business", marketing: "business", cs: "business", carteira: "business",
  marca_propria: null, comissoes: null, portais: null, margem: null,
};
export const COTAS_2027: Readonly<Record<Plano, Cotas>> = {
  free: { reunioes: 0, vendedores: 1, propostas: 0, usuarios: 1 },
  standard: { reunioes: 0, vendedores: 3, propostas: 0, usuarios: 3 },
  pro: { reunioes: 10, vendedores: null, propostas: null, usuarios: 5 },
  business: { reunioes: null, vendedores: null, propostas: null, usuarios: 10 },
  ultra: { reunioes: null, vendedores: null, propostas: null, usuarios: 20 },
};
export const TOKENS_2027: Readonly<Record<Plano, number>> = { free: 0, standard: 0, pro: 2_000_000, business: 6_000_000, ultra: 12_000_000 };

export type LinhaDaMatriz = { recurso: string; minimo: string; planos: string[] | null };

/** Os planos que tinham a funcionalidade antes: a linha gravada (chave por plano ou mínimo) ou o padrão de 2027. */
export function planosAntesDaPme(recurso: Recurso, linha: LinhaDaMatriz | undefined): Plano[] {
  if (linha && Array.isArray(linha.planos)) return PLANOS.filter((p) => linha.planos!.includes(p));
  const min = linha && (PLANOS as string[]).includes(linha.minimo) ? (linha.minimo as Plano) : MINIMO_2027[recurso];
  return min ? PLANOS.slice(PLANOS.indexOf(min)) : [];
}

/** Quem herda: quem PAGA um plano fechado (o Custom não muda). */
export function planoQueHerdaNaPme(plano: unknown): Exclude<Plano, "free"> | null {
  return plano === "standard" || plano === "pro" || plano === "business" || plano === "ultra" ? plano : null;
}

/**
 * O que o plano abria antes da virada. As duas funcionalidades novas entram na herança de quem já tinha o
 * equivalente: as Comissões com a Equipe (eram uma tela só) e o portal do cliente com Propostas ou Contratos
 * (o aceite online vinha com elas).
 */
export function herancaDaPme(plano: Exclude<Plano, "free">, linhas: ReadonlyMap<string, LinhaDaMatriz>, desde: string): Herdado {
  const recursos = new Set((Object.keys(RECURSOS) as Recurso[]).filter((r) => planosAntesDaPme(r, linhas.get(r)).includes(plano)));
  if (recursos.has("team")) recursos.add("comissoes");
  if (recursos.has("produtos")) recursos.add("margem"); // a margem vinha com a Precificação
  if (recursos.has("propostas") || recursos.has("contratos")) recursos.add("portais");
  const cotas: Cotas = { ...COTAS_2027[plano] };
  for (const item of Object.keys(COTA_DO_RECURSO) as (keyof Cotas)[]) {
    if (!recursos.has(COTA_DO_RECURSO[item]!)) cotas[item] = 0;
  }
  return { plano, recursos: [...recursos], cotas, tokens: TOKENS_2027[plano], desde };
}

const maior = (a: number | null, b: number | null) => (a === null || b === null ? null : Math.max(a, b));

/** Junta a herança nova com a de antes (a da melhorias-54, do mesmo plano): fica o que cada uma tiver a mais. */
export function juntarHerancas(antes: Herdado | null | undefined, nova: Herdado): Herdado {
  if (!antes || antes.plano !== nova.plano || antes.personalizado) return nova;
  const cotas = { ...nova.cotas };
  for (const k of Object.keys(cotas) as (keyof Cotas)[]) cotas[k] = maior(cotas[k], antes.cotas?.[k] === undefined ? 0 : antes.cotas[k]); // null (ilimitado) na de antes ganha
  return { ...nova, recursos: [...new Set([...nova.recursos, ...(antes.recursos ?? [])])], cotas, tokens: Math.max(nova.tokens, antes.tokens ?? 0) };
}
