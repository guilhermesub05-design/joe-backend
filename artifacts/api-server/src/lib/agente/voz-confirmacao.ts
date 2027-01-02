// Voz ao vivo executando: o que grava só roda depois do "pode" FALADO pela pessoa. Puro.
// 1ª chamada (sem confirmado) → fica pendente e o JOE pergunta. 2ª chamada (confirmado=true, mesmos dados, em até
// 2 min) só executa se, DEPOIS da pergunta, a transcrição da fala da pessoa (que vem do áudio dela, não do modelo)
// tiver um "sim/pode" sem "não". O modelo sozinho nunca se autoconfirma. Apagar memória pede confirmação reforçada.
export const NA_VOZ_QUE_GRAVA = ["marcar_followup", "mover_card", "editar_negocio", "dar_dono", "anotar_lead", "criar_lembrete", "lembrar", "esquecer"] as const;
export const REFORCADAS = new Set(["esquecer"]);
export const MIN_MS = 1_200, MAX_MS = 120_000;

export type Pendencias = Map<string, number>;
export type Fala = { t: number; texto: string };
export function chaveDoPedido(nome: string, args: Record<string, unknown>): string {
  const limpo = Object.fromEntries(Object.entries(args).filter(([k]) => k !== "confirmado").sort(([a], [b]) => a.localeCompare(b)));
  return `${nome}:${JSON.stringify(limpo)}`;
}
const NAO = /\b(n[ãa]o|espera|cancela|cancelar|deixa pra l[áa]|pera)\b/i;
const SIM = /\b(sim|pode|podes|confirmo|confirma|confirmado|isso|manda|faz|faça|fechado|ok|okay|beleza|claro|certo|positivo|vai)\b/i;
const SIM_REFORCADO = /\b(pode apagar|apaga|apague|pode esquecer|esquece|esqueça|confirmo)\b/i;
/** A fala da pessoa depois da pergunta diz sim (e não diz não)? Reforçada: precisa dizer "pode apagar", "apaga" ou "confirmo". */
export function falaConfirma(falas: Fala[], desde: number, reforcada: boolean): boolean {
  // Vale a ÚLTIMA fala da pessoa depois da pergunta ("não, espera… sim, pode" termina em sim).
  const ultima = [...falas].reverse().find((f) => f.t > desde)?.texto.trim() ?? "";
  if (!ultima || NAO.test(ultima)) return false;
  return reforcada ? SIM_REFORCADO.test(ultima) : SIM.test(ultima);
}
export type DecisaoNaVoz = "perguntar" | "executar" | "perguntar_de_novo" | "sem_fala";
export function decidirNaVoz(p: Pendencias, nome: string, args: Record<string, unknown>, agora: number, falas: Fala[]): DecisaoNaVoz {
  const k = chaveDoPedido(nome, args);
  for (const [c, t] of p) if (agora - t > MAX_MS) p.delete(c);
  if (args.confirmado !== true) { p.set(k, agora); return "perguntar"; }
  const t = p.get(k);
  if (t === undefined || agora - t < MIN_MS) { p.set(k, agora); return "perguntar_de_novo"; }
  if (!falaConfirma(falas, t, REFORCADAS.has(nome))) return "sem_fala";
  p.delete(k);
  return "executar";
}
