// Issue #35: a parte pura da virada do Gratuito (testável sem banco).
import { PLANOS, type Plano } from "./plano-regras.ts";

/** Os planos da linha com o Gratuito acrescentado (na ordem da escada), sem tirar nenhum. */
export function comOGratuito(planos: readonly string[] | null, minimo: string): Plano[] {
  const base = Array.isArray(planos) ? planos : PLANOS.slice(Math.max(0, PLANOS.indexOf(minimo as Plano)));
  return PLANOS.filter((p) => p === "free" || base.includes(p));
}
