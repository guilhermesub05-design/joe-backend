import { Router, type IRouter } from "express";
import { db, proposalsTable, auditLogsTable } from "@workspace/db";
import { eq, desc } from "drizzle-orm";

const router: IRouter = Router();

router.get("/proposals", async (_req, res): Promise<void> => {
  const rows = await db.select().from(proposalsTable).orderBy(desc(proposalsTable.createdAt));
  res.json(rows.map(r => ({ ...r, valor: parseFloat(r.valor ?? "0") })));
});

router.post("/proposals", async (req, res): Promise<void> => {
  const { leadId, titulo, empresa, contato, tipo, valor, validade, conteudo, observacoes, operador } = req.body;
  if (!titulo || !empresa) { res.status(400).json({ error: "titulo e empresa obrigatórios" }); return; }
  const [row] = await db.insert(proposalsTable).values({
    leadId: leadId || null, titulo, empresa, contato: contato || null,
    tipo: tipo || "proposta", status: "rascunho",
    valor: String(parseFloat(valor) || 0),
    validade: validade || null, conteudo: conteudo || null,
    observacoes: observacoes || null, operador: operador || "Admin",
  }).returning();
  await db.insert(auditLogsTable).values({ operador: operador || "Admin", evento: "PROPOSTA_CRIADA", detalhes: `${tipo || "Proposta"} criada para ${empresa}: ${titulo}` });
  res.json({ ...row, valor: parseFloat(row.valor ?? "0") });
});

router.put("/proposals/:id", async (req, res): Promise<void> => {
  const id = parseInt(req.params.id);
  const { status, conteudo, observacoes, valor, validade, titulo, contato } = req.body;
  const updates: Record<string, unknown> = {};
  if (status    !== undefined) updates.status     = status;
  if (conteudo  !== undefined) updates.conteudo   = conteudo;
  if (observacoes !== undefined) updates.observacoes = observacoes;
  if (valor     !== undefined) updates.valor      = String(parseFloat(valor) || 0);
  if (validade  !== undefined) updates.validade   = validade;
  if (titulo    !== undefined) updates.titulo     = titulo;
  if (contato   !== undefined) updates.contato    = contato;
  const [row] = await db.update(proposalsTable).set(updates).where(eq(proposalsTable.id, id)).returning();
  if (!row) { res.status(404).json({ error: "não encontrado" }); return; }
  await db.insert(auditLogsTable).values({ operador: req.body.operador || "Admin", evento: "PROPOSTA_ATUALIZADA", detalhes: `Proposta #${id} → status: ${status || "editada"}` });
  res.json({ ...row, valor: parseFloat(row.valor ?? "0") });
});

router.delete("/proposals/:id", async (req, res): Promise<void> => {
  const id = parseInt(req.params.id);
  await db.delete(proposalsTable).where(eq(proposalsTable.id, id));
  res.json({ ok: true });
});

export default router;
