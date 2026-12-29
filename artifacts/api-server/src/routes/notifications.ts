import { Router, type IRouter } from "express";
import { eq, and, or, lte, isNull, desc, notInArray, asc } from "drizzle-orm";
import { db, notificationsTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { alcance } from "../lib/alcance";
import { ehDiretoria, type Papel } from "../lib/permissoes";
import type { Request } from "express";

// De quem são as notificações que esta pessoa vê. A gestão escolhe pelo
// ?seller_id (ou vê todas); o vendedor vê as dele e as da empresa inteira (sem
// dono) — o ?seller_id que ele mandar é ignorado. Sem isto, bastava trocar o
// número para ler os lembretes de reunião de um colega.
function vendedorDasNotificacoes(req: Request, pedido: unknown): number | null {
  const a = alcance(req);
  if (a.tipo === "meus") return a.sellerId;
  if (a.tipo === "nada") return -1;
  return toInt(pedido);
}

// Notificação marcada para_diretoria (o pedido de upgrade do gestor, em
// routes/plano.ts) só existe para o diretor e o Master Admin: o vendedor e o
// gestor não a veem, não a contam no sino e não a marcam como lida.
function soDaDiretoria(req: Request) {
  return ehDiretoria(req.user?.role as Papel | undefined) ? undefined : eq(notificationsTable.paraDiretoria, false);
}

const router: IRouter = Router();

function toInt(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = parseInt(String(v), 10);
  return isNaN(n) ? null : n;
}

// A notification is "active" (visible) when it has no remindAt (immediate)
// or its remindAt has already passed. This makes scheduled reminders surface
// on their own without a background job.
function activeCond(sellerId: number | null, oid: number, req: Request) {
  const due = or(isNull(notificationsTable.remindAt), lte(notificationsTable.remindAt, new Date()));
  if (sellerId === null) return and(eq(notificationsTable.ownerId, oid), due, soDaDiretoria(req));
  // O lead novo do site chega sem dono para a gestão distribuir: não é do vendedor. E a
  // proposta sem vendedor (aberta ou aceita pelo cliente) é da gestão, não de todo vendedor. Nem o lembrete que a
  // gestão pediu ao JOE (melhorias-115).
  return and(eq(notificationsTable.ownerId, oid), due, soDaDiretoria(req), or(
    eq(notificationsTable.sellerId, sellerId),
    and(isNull(notificationsTable.sellerId), notInArray(notificationsTable.tipo, ["lead_novo", "proposta_aberta", "proposta_aceita", "lembrete"])),
  ));
}

// ── List active notifications (optional ?seller_id) ───────────────
router.get("/notifications", async (req, res): Promise<void> => {
  const sellerId = vendedorDasNotificacoes(req, req.query.seller_id);
  const oid = ownerId(req);
  const rows = await db
    .select()
    .from(notificationsTable)
    .where(activeCond(sellerId, oid, req))
    // Issue #35: as não lidas primeiro — antes, o sino contava não lidas que não cabiam nas 50 da lista.
    .orderBy(asc(notificationsTable.lida), desc(notificationsTable.createdAt))
    .limit(50);
  res.json(rows);
});

// ── Unread count of active notifications ──────────────────────────
router.get("/notifications/unread-count", async (req, res): Promise<void> => {
  const sellerId = vendedorDasNotificacoes(req, req.query.seller_id);
  const oid = ownerId(req);
  const rows = await db
    .select()
    .from(notificationsTable)
    .where(and(activeCond(sellerId, oid, req), eq(notificationsTable.lida, false)));
  res.json({ count: rows.length });
});

// ── Mark one as read ──────────────────────────────────────────────
router.post("/notifications/:id/read", async (req, res): Promise<void> => {
  const id = toInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  const oid = ownerId(req);
  if (id === null) { res.status(400).json({ error: "ID inválido" }); return; }
  const dele = vendedorDasNotificacoes(req, undefined);
  await db.update(notificationsTable).set({ lida: true }).where(and(
    eq(notificationsTable.id, id), eq(notificationsTable.ownerId, oid),
    dele === null ? undefined : or(eq(notificationsTable.sellerId, dele), isNull(notificationsTable.sellerId)),
    soDaDiretoria(req),
  ));
  res.json({ success: true });
});

// ── Mark all as read ──────────────────────────────────────────────
router.post("/notifications/read-all", async (req, res): Promise<void> => {
  const sellerId = vendedorDasNotificacoes(req, req.body?.seller_id);
  const oid = ownerId(req);
  await db.update(notificationsTable).set({ lida: true }).where(activeCond(sellerId, oid, req));
  res.json({ success: true });
});

export default router;
