import { Router, type IRouter } from "express";
import { desc } from "drizzle-orm";
import { db, auditLogsTable } from "@workspace/db";

const router: IRouter = Router();

router.get("/audit", async (req, res): Promise<void> => {
  const limit = parseInt(String(req.query.limit ?? "50"), 10) || 50;

  const logs = await db.select().from(auditLogsTable).orderBy(desc(auditLogsTable.timestamp)).limit(limit);

  res.json(logs);
});

export default router;
