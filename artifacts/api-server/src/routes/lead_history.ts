import { Router, type IRouter } from "express";
import { db, leadHistoryTable, auditLogsTable } from "@workspace/db";
import { eq, and, desc } from "drizzle-orm";
import { ownerId } from "../lib/tenant";

const router: IRouter = Router();

router.get("/leads/:id/history", async (req, res): Promise<void> => {
  const id = parseInt(req.params.id);
  const oid = ownerId(req);
  const rows = await db.select().from(leadHistoryTable).where(and(eq(leadHistoryTable.leadId, id), eq(leadHistoryTable.ownerId, oid))).orderBy(desc(leadHistoryTable.createdAt));
  res.json(rows);
});

router.post("/leads/:id/history", async (req, res): Promise<void> => {
  const id = parseInt(req.params.id);
  const oid = ownerId(req);
  const { tipo, titulo, descricao, operador } = req.body;
  if (!tipo || !titulo) { res.status(400).json({ error: "tipo e titulo obrigatórios" }); return; }
  const [row] = await db.insert(leadHistoryTable).values({ ownerId: oid, leadId: id, tipo, titulo, descricao: descricao || null, operador: operador || "Admin" }).returning();
  await db.insert(auditLogsTable).values({ ownerId: oid, operador: operador || "Admin", evento: "LEAD_HISTORICO", detalhes: `[${tipo.toUpperCase()}] ${titulo} — Lead #${id}` });
  res.json(row);
});

export default router;
