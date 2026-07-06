import { Router, type IRouter } from "express";
import { eq, and, or, lte, isNull, desc } from "drizzle-orm";
import { db, notificationsTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";

const router: IRouter = Router();

function toInt(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = parseInt(String(v), 10);
  return isNaN(n) ? null : n;
}

// A notification is "active" (visible) when it has no remindAt (immediate)
// or its remindAt has already passed. This makes scheduled reminders surface
// on their own without a background job.
function activeCond(sellerId: number | null, oid: number) {
  const due = or(isNull(notificationsTable.remindAt), lte(notificationsTable.remindAt, new Date()));
  if (sellerId === null) return and(eq(notificationsTable.ownerId, oid), due);
  return and(eq(notificationsTable.ownerId, oid), or(eq(notificationsTable.sellerId, sellerId), isNull(notificationsTable.sellerId)), due);
}

// ── List active notifications (optional ?seller_id) ───────────────
router.get("/notifications", async (req, res): Promise<void> => {
  const sellerId = toInt(req.query.seller_id);
  const oid = ownerId(req);
  const rows = await db
    .select()
    .from(notificationsTable)
    .where(activeCond(sellerId, oid))
    .orderBy(desc(notificationsTable.createdAt))
    .limit(50);
  res.json(rows);
});

// ── Unread count of active notifications ──────────────────────────
router.get("/notifications/unread-count", async (req, res): Promise<void> => {
  const sellerId = toInt(req.query.seller_id);
  const oid = ownerId(req);
  const rows = await db
    .select()
    .from(notificationsTable)
    .where(and(activeCond(sellerId, oid), eq(notificationsTable.lida, false)));
  res.json({ count: rows.length });
});

// ── Mark one as read ──────────────────────────────────────────────
router.post("/notifications/:id/read", async (req, res): Promise<void> => {
  const id = toInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  const oid = ownerId(req);
  if (id === null) { res.status(400).json({ error: "ID inválido" }); return; }
  await db.update(notificationsTable).set({ lida: true }).where(and(eq(notificationsTable.id, id), eq(notificationsTable.ownerId, oid)));
  res.json({ success: true });
});

// ── Mark all as read ──────────────────────────────────────────────
router.post("/notifications/read-all", async (req, res): Promise<void> => {
  const sellerId = toInt(req.body?.seller_id);
  const oid = ownerId(req);
  await db.update(notificationsTable).set({ lida: true }).where(activeCond(sellerId, oid));
  res.json({ success: true });
});

export default router;
