// Issue #35: a parte pura da virada do Gratuito (testável sem banco).
import { PLANOS, type Plano } from "./plano-regras.ts";

/** Os planos da linha com o Gratuito acrescentado (na ordem da escada), sem tirar nenhum. */
export function comOGratuito(planos: readonly string[] | null, minimo: string): Plano[] {
  const base = Array.isArray(planos) ? planos : PLANOS.slice(Math.max(0, PLANOS.indexOf(minimo as Plano)));
  return PLANOS.filter((p) => p === "free" || base.includes(p));
}

/** Grade enxuta (#37): as linhas da matriz que mudam (o agente desce ao Essential; as campanhas sobem ao Pro). */
export const MUDANCAS_DA_GRADE: Readonly<Record<string, Plano>> = { funil: "pro", b2bai: "business" };

/** Os planos da linha depois da grade: a partir do novo mínimo (chave por plano, na ordem da escada). */
export function planosDaGrade(minimo: Plano): Plano[] {
  return PLANOS.slice(PLANOS.indexOf(minimo));
}

/** O que cada plano PERDE na virada (para a herança de quem já paga): estava antes e não está depois. */
export function perdasDaGrade(antes: ReadonlyMap<string, readonly string[]>): Partial<Record<Plano, string[]>> {
  const r: Partial<Record<Plano, string[]>> = {};
  for (const [recurso, minimo] of Object.entries(MUDANCAS_DA_GRADE)) {
    const depois = planosDaGrade(minimo);
    for (const p of antes.get(recurso) ?? []) {
      if ((PLANOS as readonly string[]).includes(p) && !depois.includes(p as Plano)) (r[p as Plano] ??= []).push(recurso);
    }
  }
  return r;
}
