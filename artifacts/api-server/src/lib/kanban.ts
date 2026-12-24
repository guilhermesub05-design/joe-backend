// Move um lead (CRM principal, leadsTable) pra uma lista do Kanban — mesma
// regra de leads.ts (POST /leads/move) e board.ts (toggle de is_won em lote):
// mantém o `estagio` legado coerente com o is_won da lista de destino e grava/
// limpa `closed_at` só na transição real (preserva a data de quem já estava
// fechado, não conta 2x um card que só mudou de coluna dentro de "fechado").
// Extraído aqui pra ser reusado pelo motor de fluxo (nó `moveKanban`) sem
// duplicar a lógica pela 3ª vez.
import { eq, and } from "drizzle-orm";
import { db, leadsTable, boardListsTable } from "@workspace/db";

export async function moverLeadParaLista(oid: number, leadId: number, listId: number): Promise<boolean> {
  const [list] = await db.select().from(boardListsTable).where(and(eq(boardListsTable.id, listId), eq(boardListsTable.ownerId, oid)));
  if (!list) return false;

  const [leadAntes] = await db.select({ estagio: leadsTable.estagio }).from(leadsTable).where(and(eq(leadsTable.id, leadId), eq(leadsTable.ownerId, oid)));
  if (!leadAntes) return false;

  const entrouGanho = list.isWon && leadAntes.estagio !== "ganho";
  const saiuGanho = !list.isWon && leadAntes.estagio === "ganho";
  const updateData: Record<string, unknown> = { listId, estagio: list.isWon ? "ganho" : "prospeccao" };
  if (entrouGanho) updateData.closedAt = new Date();
  else if (saiuGanho) updateData.closedAt = null;

  await db.update(leadsTable).set(updateData).where(and(eq(leadsTable.id, leadId), eq(leadsTable.ownerId, oid)));
  return true;
}
