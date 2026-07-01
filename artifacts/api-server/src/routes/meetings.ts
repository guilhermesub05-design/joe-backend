import { Router, type IRouter } from "express";
import { eq, and, gte, desc, asc } from "drizzle-orm";
import { db, meetingsTable, notificationsTable, leadsTable, sellersTable, auditLogsTable } from "@workspace/db";

const router: IRouter = Router();

function toInt(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = parseInt(String(v), 10);
  return isNaN(n) ? null : n;
}

// ── List meetings (optional ?seller_id, ?lead_id, ?upcoming=1) ─────
router.get("/meetings", async (req, res): Promise<void> => {
  const sellerId = toInt(req.query.seller_id);
  const leadId = toInt(req.query.lead_id);
  const upcoming = String(req.query.upcoming ?? "") === "1";

  const conds = [];
  if (sellerId !== null) conds.push(eq(meetingsTable.sellerId, sellerId));
  if (leadId !== null) conds.push(eq(meetingsTable.leadId, leadId));
  if (upcoming) conds.push(gte(meetingsTable.scheduledAt, new Date()));

  const rows = await db
    .select()
    .from(meetingsTable)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(upcoming ? asc(meetingsTable.scheduledAt) : desc(meetingsTable.scheduledAt));

  res.json(rows);
});

// ── Create meeting + auto reminder notification ───────────────────
router.post("/meetings", async (req, res): Promise<void> => {
  const { titulo, descricao, local, scheduled_at, scheduledAt, lead_id, seller_id, reminder_minutes } = req.body as Record<string, unknown>;

  const when = scheduled_at ?? scheduledAt;
  if (!titulo) { res.status(400).json({ error: "titulo é obrigatório" }); return; }
  if (!when) { res.status(400).json({ error: "Data/hora (scheduled_at) é obrigatória" }); return; }

  const scheduled = new Date(String(when));
  if (isNaN(scheduled.getTime())) { res.status(400).json({ error: "Data/hora inválida" }); return; }

  const leadId = toInt(lead_id);
  const sellerId = toInt(seller_id);
  const reminderMinutes = toInt(reminder_minutes) ?? 30;

  const [meeting] = await db.insert(meetingsTable).values({
    leadId,
    sellerId,
    titulo: String(titulo),
    descricao: descricao ? String(descricao) : null,
    local: local ? String(local) : null,
    scheduledAt: scheduled,
    reminderMinutes,
  }).returning();

  // Resolve names for a friendlier reminder message.
  let leadName = "";
  if (leadId !== null) {
    const [l] = await db.select().from(leadsTable).where(eq(leadsTable.id, leadId));
    leadName = l?.empresa || l?.nome || "";
  }

  const remindAt = new Date(scheduled.getTime() - reminderMinutes * 60_000);
  const quando = scheduled.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });

  await db.insert(notificationsTable).values({
    sellerId,
    tipo: "reuniao",
    titulo: "Lembrete de reunião",
    mensagem: `${meeting.titulo}${leadName ? " · " + leadName : ""} — ${quando}`,
    meetingId: meeting.id,
    remindAt,
  });

  await db.insert(auditLogsTable).values({
    operador: "Sistema",
    evento: "REUNIAO_AGENDADA",
    detalhes: `Reunião "${meeting.titulo}" agendada para ${quando}${leadName ? " com " + leadName : ""}`,
  });

  res.json(meeting);
});

// ── Update meeting ────────────────────────────────────────────────
router.put("/meetings/:id", async (req, res): Promise<void> => {
  const id = toInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (id === null) { res.status(400).json({ error: "ID inválido" }); return; }

  const { titulo, descricao, local, scheduled_at, scheduledAt, lead_id, seller_id, reminder_minutes, status } = req.body as Record<string, unknown>;
  const upd: Record<string, unknown> = {};
  if (titulo !== undefined) upd.titulo = String(titulo);
  if (descricao !== undefined) upd.descricao = descricao ? String(descricao) : null;
  if (local !== undefined) upd.local = local ? String(local) : null;
  const when = scheduled_at ?? scheduledAt;
  if (when !== undefined) {
    const d = new Date(String(when));
    if (isNaN(d.getTime())) { res.status(400).json({ error: "Data/hora inválida" }); return; }
    upd.scheduledAt = d;
  }
  if (lead_id !== undefined) upd.leadId = toInt(lead_id);
  if (seller_id !== undefined) upd.sellerId = toInt(seller_id);
  if (reminder_minutes !== undefined) upd.reminderMinutes = toInt(reminder_minutes) ?? 30;
  if (status !== undefined) upd.status = status;

  const [meeting] = await db.update(meetingsTable).set(upd).where(eq(meetingsTable.id, id)).returning();
  if (!meeting) { res.status(404).json({ error: "Reunião não encontrada" }); return; }
  res.json(meeting);
});

// ── Delete meeting (and its reminders) ────────────────────────────
router.delete("/meetings/:id", async (req, res): Promise<void> => {
  const id = toInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (id === null) { res.status(400).json({ error: "ID inválido" }); return; }
  await db.delete(notificationsTable).where(eq(notificationsTable.meetingId, id));
  const [meeting] = await db.delete(meetingsTable).where(eq(meetingsTable.id, id)).returning();
  if (!meeting) { res.status(404).json({ error: "Reunião não encontrada" }); return; }
  res.json({ success: true });
});

export default router;
