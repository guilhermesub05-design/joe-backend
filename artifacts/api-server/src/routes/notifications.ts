import { Router, type IRouter } from "express";
import { eq, and, or, lte, isNull, desc } from "drizzle-orm";
import { db, notificationsTable } from "@workspace/db";

const router: IRouter = Router();

function toInt(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = parseInt(String(v), 10);
  return isNaN(n) ? null : n;
}

// A notification is "active" (visible) when it has no remindAt (immediate)
// or its remindAt has already passed. This makes scheduled reminders surface
// on their own without a background job.
function activeCond(sellerId: number | null) {
  const due = or(isNull(notificationsTable.remindAt), lte(notificationsTable.remindAt, new Date()));
  if (sellerId === null) return due;
  return and(or(eq(notificationsTable.sellerId, sellerId), isNull(notificationsTable.sellerId)), due);
}

// ── List active notifications (optional ?seller_id) ───────────────
router.get("/notifications", async (req, res): Promise<void> => {
  const sellerId = toInt(req.query.seller_id);
  const rows = await db
    .select()
    .from(notificationsTable)
    .where(activeCond(sellerId))
    .orderBy(desc(notificationsTable.createdAt))
    .limit(50);
  res.json(rows);
});

// ── Unread count of active notifications ──────────────────────────
router.get("/notifications/unread-count", async (req, res): Promise<void> => {
  const sellerId = toInt(req.query.seller_id);
  const rows = await db
    .select()
    .from(notificationsTable)
    .where(and(activeCond(sellerId), eq(notificationsTable.lida, false)));
  res.json({ count: rows.length });
});

// ── Mark one as read ──────────────────────────────────────────────
router.post("/notifications/:id/read", async (req, res): Promise<void> => {
  const id = toInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (id === null) { res.status(400).json({ error: "ID inválido" }); return; }
  await db.update(notificationsTable).set({ lida: true }).where(eq(notificationsTable.id, id));
  res.json({ success: true });
});

// ── Mark all as read ──────────────────────────────────────────────
router.post("/notifications/read-all", async (req, res): Promise<void> => {
  const sellerId = toInt(req.body?.seller_id);
  await db.update(notificationsTable).set({ lida: true }).where(activeCond(sellerId));
  res.json({ success: true });
});

export default router;
