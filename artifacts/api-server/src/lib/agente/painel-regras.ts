// Painel do Jarvis: o que o JOE fez no período e o que deu resultado. Puro: classifica os registros do histórico.
export type TipoFeito = "followup" | "mover" | "dono" | "remarcar" | "nota" | "lead_meta";
export const NOME_DO_TIPO: Record<TipoFeito, string> = {
  followup: "Follow-ups marcados", mover: "Negócios movidos", dono: "Negócios com dono novo", remarcar: "Follow-ups remarcados",
  nota: "Anotações", lead_meta: "Leads e mensagens pela Meta",
};
/** Registro do histórico feito pelo JOE (operador "Agente JOE (…)" ou "JOE (Meta)") → o tipo da ação. */
export function tipoDoRegistro(operador: string | null, titulo: string | null): TipoFeito | null {
  const op = String(operador ?? ""), t = String(titulo ?? "");
  if (op === "JOE (Meta)") return "lead_meta";
  if (!/^Agente JOE\b/.test(op)) return null;
  if (/^Follow-up marcado/i.test(t)) return "followup";
  if (/remarcado/i.test(t)) return "remarcar";
  if (/^Movido para/i.test(t)) return "mover";
  if (/^Dono:/i.test(t)) return "dono";
  return "nota";
}
export type Resultado = { ganhos: number; valorGanho: number; perdidos: number; abertos: number; jaFechados: number };
export type NegocioTocado = { ganho: boolean; perdido: boolean; valor: number; fechadoEm: Date | null; primeiraAcao: Date };
/** O resultado dos negócios que o JOE tocou. "Virou venda" só conta se o negócio está ganho E a data de fechamento é
 *  DEPOIS da primeira ação do JOE nele: venda fechada antes (ou sem data) não é creditada ao JOE (vai em jaFechados). */
export function resultadoDosTocados(negocios: NegocioTocado[]): Resultado {
  const r: Resultado = { ganhos: 0, valorGanho: 0, perdidos: 0, abertos: 0, jaFechados: 0 };
  for (const n of negocios) {
    if (n.ganho) {
      if (n.fechadoEm && n.fechadoEm.getTime() > n.primeiraAcao.getTime()) { r.ganhos++; r.valorGanho += n.valor; } else r.jaFechados++;
    } else if (n.perdido) r.perdidos++; else r.abertos++;
  }
  return r;
}
