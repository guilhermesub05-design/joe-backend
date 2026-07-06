import { Router, type IRouter } from "express";
import { eq, and, gte, desc, asc } from "drizzle-orm";
import { db, meetingsTable, notificationsTable, leadsTable, sellersTable, auditLogsTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { isWppConnected, sendWppText } from "../lib/whatsapp";
import { sendEmailForOwner, isEmailConfiguredForOwner } from "../lib/email";

const router: IRouter = Router();

function toInt(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = parseInt(String(v), 10);
  return isNaN(n) ? null : n;
}

// Notifica o lead (cliente) por e-mail e/ou WhatsApp sobre a reunião.
// Best-effort: nunca lança — falha de canal não deve derrubar o agendamento.
async function notifyMeeting(
  oid: number,
  meeting: typeof meetingsTable.$inferSelect,
  action: "agendada" | "atualizada",
): Promise<{ email: boolean; whatsapp: boolean }> {
  const out = { email: false, whatsapp: false };
  if (meeting.leadId == null) return out;

  const [lead] = await db.select().from(leadsTable).where(and(eq(leadsTable.id, meeting.leadId), eq(leadsTable.ownerId, oid)));
  if (!lead) return out;

  const quando = new Date(meeting.scheduledAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
  const nome = lead.nome || lead.empresa || "";
  const verbo = action === "agendada" ? "foi agendada" : "foi atualizada";
  const linhas = [
    nome ? `Olá, ${nome}!` : "Olá!",
    ``,
    `Sua reunião "${meeting.titulo}" ${verbo}.`,
    `📅 Data/hora: ${quando}`,
    meeting.local ? `📍 Local: ${meeting.local}` : "",
    meeting.descricao ? `\n${meeting.descricao}` : "",
  ].filter(Boolean);
  const texto = linhas.join("\n");

  // E-mail
  if (lead.email && (await isEmailConfiguredForOwner(oid))) {
    try {
      await sendEmailForOwner(oid, {
        to: [lead.email],
        subject: `Reunião ${action}: ${meeting.titulo} — ${quando}`,
        text: texto,
      });
      out.email = true;
    } catch { /* best-effort */ }
  }

  // WhatsApp (sessão QR conectada)
  const phone = String(lead.telefone ?? "").replace(/\D/g, "");
  if (phone.length >= 10 && isWppConnected()) {
    try {
      await sendWppText(phone, texto);
      out.whatsapp = true;
    } catch { /* best-effort */ }
  }

  return out;
}

// ── List meetings (optional ?seller_id, ?lead_id, ?upcoming=1) ─────
router.get("/meetings", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const sellerId = toInt(req.query.seller_id);
  const leadId = toInt(req.query.lead_id);
  const upcoming = String(req.query.upcoming ?? "") === "1";

  const conds = [eq(meetingsTable.ownerId, oid)];
  if (sellerId !== null) conds.push(eq(meetingsTable.sellerId, sellerId));
  if (leadId !== null) conds.push(eq(meetingsTable.leadId, leadId));
  if (upcoming) conds.push(gte(meetingsTable.scheduledAt, new Date()));

  const rows = await db
    .select()
    .from(meetingsTable)
    .where(and(...conds))
    .orderBy(upcoming ? asc(meetingsTable.scheduledAt) : desc(meetingsTable.scheduledAt));

  res.json(rows);
});

// ── Create meeting + auto reminder notification ───────────────────
router.post("/meetings", async (req, res): Promise<void> => {
  const oid = ownerId(req);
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
    ownerId: oid,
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
    const [l] = await db.select().from(leadsTable).where(and(eq(leadsTable.id, leadId), eq(leadsTable.ownerId, oid)));
    leadName = l?.empresa || l?.nome || "";
  }

  const remindAt = new Date(scheduled.getTime() - reminderMinutes * 60_000);
  const quando = scheduled.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });

  await db.insert(notificationsTable).values({
    ownerId: oid,
    sellerId,
    tipo: "reuniao",
    titulo: "Lembrete de reunião",
    mensagem: `${meeting.titulo}${leadName ? " · " + leadName : ""} — ${quando}`,
    meetingId: meeting.id,
    remindAt,
  });

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: "Sistema",
    evento: "REUNIAO_AGENDADA",
    detalhes: `Reunião "${meeting.titulo}" agendada para ${quando}${leadName ? " com " + leadName : ""}`,
  });

  const notified = await notifyMeeting(oid, meeting, "agendada");
  res.json({ ...meeting, notificado: notified });
});

// ── Update meeting ────────────────────────────────────────────────
router.put("/meetings/:id", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = toInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (id === null) { res.status(400).json({ error: "ID inválido" }); return; }

  const { titulo, descricao, local, scheduled_at, scheduledAt, lead_id, seller_id, reminder_minutes, status, notify } = req.body as Record<string, unknown>;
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

  const [meeting] = await db.update(meetingsTable).set(upd).where(and(eq(meetingsTable.id, id), eq(meetingsTable.ownerId, oid))).returning();
  if (!meeting) { res.status(404).json({ error: "Reunião não encontrada" }); return; }

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: "Sistema",
    evento: "REUNIAO_ATUALIZADA",
    detalhes: `Reunião "${meeting.titulo}" (ID ${id}) atualizada`,
  });

  // Notifica o cliente sobre a mudança quando solicitado (default: sim).
  const shouldNotify = notify === undefined ? true : Boolean(notify);
  const notified = shouldNotify ? await notifyMeeting(oid, meeting, "atualizada") : { email: false, whatsapp: false };
  res.json({ ...meeting, notificado: notified });
});

// ── Delete meeting (and its reminders) ────────────────────────────
router.delete("/meetings/:id", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = toInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (id === null) { res.status(400).json({ error: "ID inválido" }); return; }
  await db.delete(notificationsTable).where(and(eq(notificationsTable.meetingId, id), eq(notificationsTable.ownerId, oid)));
  const [meeting] = await db.delete(meetingsTable).where(and(eq(meetingsTable.id, id), eq(meetingsTable.ownerId, oid))).returning();
  if (!meeting) { res.status(404).json({ error: "Reunião não encontrada" }); return; }
  res.json({ success: true });
});

export default router;
