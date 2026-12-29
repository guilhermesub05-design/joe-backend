// Issue #33: o "% avançaram" do funil do Dashboard. Antes era a quantidade de
// HOJE numa etapa dividida pela da anterior — retrato, não passagem: com mais
// negócios parados na etapa 2 do que na 1, dava 1517%. Agora é a conta do
// funil acumulado: chegaram até a etapa = os que estão nela, nas seguintes ou
// ganharam. Dos que chegaram à anterior, quantos chegaram a esta — nunca passa
// de 100%. Os perdidos ficam de fora (não se sabe em que etapa pararam), e com
// menos de BASE_MINIMA negócios na anterior não há base: fica sem número.

export const BASE_MINIMA = 5;

export type EtapaDoFunil = { count: number; terminal: boolean; ganho: boolean };

/** Um % por etapa (na ordem do Kanban), ou null: na 1ª, nas terminais (ganho, perdido) e sem base. */
export function conversaoPorEtapa(etapas: readonly EtapaDoFunil[], baseMinima = BASE_MINIMA): (number | null)[] {
  const ganhos = etapas.filter((e) => e.ganho).reduce((s, e) => s + e.count, 0);
  const abertas = etapas.map((e, i) => ({ ...e, i })).filter((e) => !e.terminal);
  // Chegaram à etapa aberta k = soma das abertas de k em diante + os ganhos.
  const chegaram = new Map<number, number>();
  let acumulado = ganhos;
  for (let k = abertas.length - 1; k >= 0; k--) { acumulado += abertas[k].count; chegaram.set(abertas[k].i, acumulado); }
  const out: (number | null)[] = etapas.map(() => null);
  for (let k = 1; k < abertas.length; k++) {
    const antes = chegaram.get(abertas[k - 1].i)!, aqui = chegaram.get(abertas[k].i)!;
    out[abertas[k].i] = antes >= baseMinima ? Math.round((aqui / antes) * 1000) / 10 : null;
  }
  return out;
}
