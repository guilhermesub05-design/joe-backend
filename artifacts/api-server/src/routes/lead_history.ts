import { Router, type IRouter } from "express";
import { db, leadHistoryTable, auditLogsTable } from "@workspace/db";
import { eq, desc } from "drizzle-orm";

const router: IRouter = Router();

router.get("/leads/:id/history", async (req, res): Promise<void> => {
  const id = parseInt(req.params.id);
  const rows = await db.select().from(leadHistoryTable).where(eq(leadHistoryTable.leadId, id)).orderBy(desc(leadHistoryTable.createdAt));
  res.json(rows);
});

router.post("/leads/:id/history", async (req, res): Promise<void> => {
  const id = parseInt(req.params.id);
  const { tipo, titulo, descricao, operador } = req.body;
  if (!tipo || !titulo) { res.status(400).json({ error: "tipo e titulo obrigatórios" }); return; }
  const [row] = await db.insert(leadHistoryTable).values({ leadId: id, tipo, titulo, descricao: descricao || null, operador: operador || "Admin" }).returning();
  await db.insert(auditLogsTable).values({ operador: operador || "Admin", evento: "LEAD_HISTORICO", detalhes: `[${tipo.toUpperCase()}] ${titulo} — Lead #${id}` });
  res.json(row);
});

export default router;
