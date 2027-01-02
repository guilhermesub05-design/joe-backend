// Voz ao vivo executando: o que grava só roda depois do "pode" falado. Puro.
// 1ª chamada (sem confirmado) → fica pendente e o JOE pergunta; 2ª chamada (confirmado=true) com os MESMOS
// argumentos, pelo menos 1,5 s depois (tempo de ele ter perguntado) e em até 2 min → executa.
export const NA_VOZ_QUE_GRAVA = ["marcar_followup", "mover_card", "dar_dono", "anotar_lead", "criar_lembrete", "lembrar", "esquecer"] as const;
export const MIN_MS = 1_500, MAX_MS = 120_000;

export type Pendencias = Map<string, number>;
export function chaveDoPedido(nome: string, args: Record<string, unknown>): string {
  const limpo = Object.fromEntries(Object.entries(args).filter(([k]) => k !== "confirmado").sort(([a], [b]) => a.localeCompare(b)));
  return `${nome}:${JSON.stringify(limpo)}`;
}
/** O que fazer com a chamada: perguntar antes, executar agora, ou recusar (confirmou sem ter perguntado). */
export function decidirNaVoz(p: Pendencias, nome: string, args: Record<string, unknown>, agora: number): "perguntar" | "executar" | "perguntar_de_novo" {
  const k = chaveDoPedido(nome, args);
  for (const [c, t] of p) if (agora - t > MAX_MS) p.delete(c);
  if (args.confirmado !== true) { p.set(k, agora); return "perguntar"; }
  const t = p.get(k);
  if (t === undefined || agora - t < MIN_MS) { p.set(k, agora); return "perguntar_de_novo"; }
  p.delete(k);
  return "executar";
}
