import { Router, type IRouter } from "express";
import { eq, desc } from "drizzle-orm";
import { db, auditLogsTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";

const router: IRouter = Router();

router.get("/audit", async (req, res): Promise<void> => {
  const limit = parseInt(String(req.query.limit ?? "50"), 10) || 50;
  const oid = ownerId(req);
  const logs = await db.select().from(auditLogsTable).where(eq(auditLogsTable.ownerId, oid)).orderBy(desc(auditLogsTable.timestamp)).limit(limit);
  res.json(logs);
});

// POST /audit — registrar evento de auditoria (chamado pelo frontend)
router.post("/audit", async (req, res): Promise<void> => {
  const { action, user, details } = req.body;
  const oid = ownerId(req);

  if (!action && !details) {
    res.status(400).json({ error: "action ou details são obrigatórios" });
    return;
  }

  const [log] = await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: user || "Sistema",
    evento: action || "EVENTO",
    detalhes: details || action || "Evento registrado",
  }).returning();

  res.status(201).json(log);
});

export default router;
