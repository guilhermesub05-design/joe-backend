// Os negócios parados (o "em risco" do Dashboard): uma regra só, para o Dashboard e para o JOE AI.
// Em etapa aberta (nem ganho, nem perdido), sem atividade registrada há LIMIAR_DIAS ou mais; a última
// atividade é o último lead_history, ou a criação se não há nenhum. Prioridade = valor × dias parado.
export const LIMIAR_DIAS_PARADO = 7;

export type LeadParaParado = { id: number; nome: string | null; empresa: string | null; valor: string | number | null; listId: number | null; sellerId?: number | null; dataCriacao: unknown };
export type ListaParaParado = { id: number; title: string; isWon: boolean; isLost: boolean };
export type Parado = { id: number; nome: string | null; empresa: string | null; valor: number; dias_parado: number; prioridade: number; lista: string; seller_id: number | null };

export function negociosParados(
  leads: readonly LeadParaParado[], listas: readonly ListaParaParado[], historico: readonly { leadId: number; createdAt: unknown }[],
  agora: number = Date.now(), limiar: number = LIMIAR_DIAS_PARADO,
): Parado[] {
  const ganho = new Set(listas.filter((l) => l.isWon).map((l) => l.id));
  const perdido = new Set(listas.filter((l) => l.isLost).map((l) => l.id));
  const titulo = new Map(listas.map((l) => [l.id, l.title]));
  const ultimo = new Map<number, number>();
  for (const h of historico) {
    const t = new Date(h.createdAt as string).getTime();
    const c = ultimo.get(h.leadId);
    if (c === undefined || t > c) ultimo.set(h.leadId, t);
  }
  return leads
    .filter((l) => l.listId != null && !ganho.has(l.listId) && !perdido.has(l.listId))
    .map((l) => {
      const u = ultimo.get(l.id) ?? new Date(l.dataCriacao as string).getTime();
      const dias = Math.floor((agora - u) / 86_400_000);
      const valor = parseFloat(String(l.valor ?? 0)) || 0;
      return { id: l.id, nome: l.nome, empresa: l.empresa, valor, dias_parado: dias, prioridade: valor * dias, lista: titulo.get(l.listId!) ?? "", seller_id: l.sellerId ?? null };
    })
    .filter((l) => l.dias_parado >= limiar)
    .sort((a, b) => b.prioridade - a.prioridade);
}
