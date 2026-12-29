import { Router, type IRouter } from "express";
import { eq, and, gte, desc, asc } from "drizzle-orm";
import { db, meetingsTable, notificationsTable, leadsTable, sellersTable, auditLogsTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { alcance, condDoAlcance, vendedorDoQueSeCria, type Alcance } from "../lib/alcance";
import { isWppConnected, sendWppText as sendWppTextBruto } from "../lib/whatsapp";
import { comTipoDeEnvio } from "../lib/whatsapp-canal";
import { sendEmailForOwner, isEmailConfiguredForOwner } from "../lib/email";
import { sincronizarReuniao, apagarEvento, type ResultadoDoGoogle } from "../lib/google-agenda";
import { duracaoValida } from "../lib/google-agenda-regras";

// Issue #6: todo envio deste arquivo é do tipo "lembrete" (lib/whatsapp-canal.ts).
const sendWppText = (...a: Parameters<typeof sendWppTextBruto>) => comTipoDeEnvio("lembrete", () => sendWppTextBruto(...a));

// O Google Agenda tem até 10 s; passando disso, a reunião segue e o evento chega em seguida.
const comPrazo = <T,>(p: Promise<T>, ms: number, valor: T): Promise<T> => Promise.race([p, new Promise<T>((ok) => setTimeout(() => ok(valor), ms))]);

const STATUS_DE_REUNIAO: readonly string[] = ["agendada", "concluida", "cancelada"];

// O negócio ligado à reunião tem de ser desta empresa (e, para o vendedor,
// dele). Sem isto, a reunião podia apontar para o lead de outro cliente.
async function leadAlcancavel(oid: number, a: Alcance, leadId: number | null): Promise<boolean> {
  if (leadId === null) return true;
  const [l] = await db.select({ id: leadsTable.id }).from(leadsTable)
    .where(and(eq(leadsTable.id, leadId), eq(leadsTable.ownerId, oid), condDoAlcance(a, leadsTable.sellerId))).limit(1);
  return !!l;
}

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
  extra: { meet?: string | null; semEmail?: boolean } = {},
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
    extra.meet ? `🎥 Google Meet: ${extra.meet}` : "",
    meeting.descricao ? `\n${meeting.descricao}` : "",
  ].filter(Boolean);
  const texto = linhas.join("\n");

  // E-mail (o convite do Google Agenda já foi para o cliente: não manda outro)
  if (lead.email && !extra.semEmail && (await isEmailConfiguredForOwner(oid))) {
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
  if (phone.length >= 10 && isWppConnected(oid)) {
    try {
      await sendWppText(oid, phone, texto);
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
  // O vendedor vê a agenda dele; a gestão, a de todos.
  const meu = condDoAlcance(alcance(req), meetingsTable.sellerId);
  if (meu) conds.push(meu);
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
// A reunião nova (melhorias-115: a tela e o Agente JOE passam por aqui): valida, grava, o lembrete do sino, o Google
// Agenda (com o Meet e o convite ao cliente) e o aviso ao cliente e ao vendedor. O vendedor só marca para ele.
export type PedidoDeReuniao = {
  titulo?: unknown; descricao?: unknown; local?: unknown; quando?: unknown; lead_id?: unknown; seller_id?: unknown;
  reminder_minutes?: unknown; notify?: unknown; duracao_minutos?: unknown; google?: unknown; convidar_google?: unknown;
};
export async function agendarReuniao(oid: number, a: Alcance, p: PedidoDeReuniao, criador: number | null): Promise<
  | { ok: true; reuniao: typeof meetingsTable.$inferSelect; notificado: Awaited<ReturnType<typeof notifyMeeting>>; google: ResultadoDoGoogle | null }
  | { ok: false; status: number; erro: string }
> {
  const { titulo, descricao, local, quando: when, lead_id, seller_id, reminder_minutes, notify, duracao_minutos, google, convidar_google } = p;
  if (!titulo) return { ok: false, status: 400, erro: "titulo é obrigatório" };
  if (!when) return { ok: false, status: 400, erro: "Data/hora (scheduled_at) é obrigatória" };

  const scheduled = new Date(String(when));
  if (isNaN(scheduled.getTime())) return { ok: false, status: 400, erro: "Data/hora inválida" };

  if (a.tipo === "nada") return { ok: false, status: 403, erro: a.motivo };
  const leadId = toInt(lead_id);
  const sellerId = vendedorDoQueSeCria(a, seller_id);
  const reminderMinutes = toInt(reminder_minutes) ?? 30;
  if (!(await leadAlcancavel(oid, a, leadId))) return { ok: false, status: 400, erro: "Lead não encontrado nesta empresa." };
  if (sellerId !== null) {
    const [s] = await db.select({ id: sellersTable.id }).from(sellersTable).where(and(eq(sellersTable.id, sellerId), eq(sellersTable.ownerId, oid))).limit(1);
    if (!s) return { ok: false, status: 400, erro: "Vendedor não encontrado nesta empresa." };
  }

  const [meeting] = await db.insert(meetingsTable).values({
    ownerId: oid,
    leadId,
    sellerId,
    titulo: String(titulo),
    descricao: descricao ? String(descricao) : null,
    local: local ? String(local) : null,
    scheduledAt: scheduled,
    reminderMinutes,
    duracaoMinutos: duracaoValida(duracao_minutos),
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

  // O checkbox "Notificar lead e vendedor" da tela manda `notify`. Ele era
  // lido no PUT e ignorado aqui — então desmarcar funcionava ao EDITAR e não
  // funcionava ao CRIAR, e o cliente recebia e-mail e WhatsApp contra a
  // vontade de quem agendou. Mesma regra dos dois lados: ausente = notifica
  // (é o padrão de quem não mexeu no checkbox).
  // O Google Agenda (se a pessoa conectou): o evento com o Meet e o convite ao cliente.
  const g = await comPrazo<ResultadoDoGoogle | null>(
    sincronizarReuniao(oid, meeting, { criador, quer: google !== false, convidar: convidar_google !== false }), 10_000, null);
  const [atual] = await db.select().from(meetingsTable).where(eq(meetingsTable.id, meeting.id));
  const shouldNotify = notify === undefined ? true : Boolean(notify);
  const notified = shouldNotify
    ? await notifyMeeting(oid, atual ?? meeting, "agendada", { meet: g?.meet ?? null, semEmail: !!g?.convidou })
    : { email: false, whatsapp: false };
  return { ok: true, reuniao: atual ?? meeting, notificado: notified, google: g };
}

router.post("/meetings", async (req, res): Promise<void> => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const r = await agendarReuniao(ownerId(req), alcance(req), { ...b, quando: b.scheduled_at ?? b.scheduledAt }, req.user?.userId ?? null);
  if (!r.ok) { res.status(r.status).json({ error: r.erro }); return; }
  res.json({ ...r.reuniao, notificado: r.notificado, google: r.google });
});

// ── Update meeting ────────────────────────────────────────────────
router.put("/meetings/:id", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = toInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (id === null) { res.status(400).json({ error: "ID inválido" }); return; }

  const { titulo, descricao, local, scheduled_at, scheduledAt, lead_id, seller_id, reminder_minutes, status, notify, duracao_minutos, google, convidar_google } = req.body as Record<string, unknown>;
  const a = alcance(req);
  const meu = condDoAlcance(a, meetingsTable.sellerId);
  // Status fora da lista chegava ao banco e voltava como erro 500.
  if (status !== undefined && !STATUS_DE_REUNIAO.includes(String(status))) { res.status(400).json({ error: "Status de reunião inválido." }); return; }
  if (lead_id !== undefined && !(await leadAlcancavel(oid, a, toInt(lead_id)))) { res.status(400).json({ error: "Lead não encontrado nesta empresa." }); return; }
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
  // Quem distribui a agenda é a gestão; o vendedor não passa a reunião adiante.
  if (seller_id !== undefined && a.tipo === "todos") {
    const sid = toInt(seller_id);
    if (sid !== null) {
      const [s] = await db.select({ id: sellersTable.id }).from(sellersTable).where(and(eq(sellersTable.id, sid), eq(sellersTable.ownerId, oid))).limit(1);
      if (!s) { res.status(400).json({ error: "Vendedor não encontrado nesta empresa." }); return; }
    }
    upd.sellerId = sid;
  }
  if (reminder_minutes !== undefined) upd.reminderMinutes = toInt(reminder_minutes) ?? 30;
  if (duracao_minutos !== undefined) upd.duracaoMinutos = duracaoValida(duracao_minutos);
  if (status !== undefined) upd.status = status;

  const [meeting] = Object.keys(upd).length === 0
    ? await db.select().from(meetingsTable).where(and(eq(meetingsTable.id, id), eq(meetingsTable.ownerId, oid), meu))
    : await db.update(meetingsTable).set(upd).where(and(eq(meetingsTable.id, id), eq(meetingsTable.ownerId, oid), meu)).returning();
  if (!meeting) { res.status(404).json({ error: "Reunião não encontrada" }); return; }

  await db.insert(auditLogsTable).values({
    ownerId: oid,
    operador: "Sistema",
    evento: "REUNIAO_ATUALIZADA",
    detalhes: `Reunião "${meeting.titulo}" (ID ${id}) atualizada`,
  });

  // O Google Agenda: muda o evento quando muda o que o cliente vê (não a cada "Concluir");
  // cancelada, o evento sai da agenda e o Google avisa o convidado.
  const mudouEvento = google !== undefined || status === "cancelada"
    || ["titulo", "descricao", "local", "scheduledAt", "leadId", "sellerId", "duracaoMinutos"].some((k) => k in upd);
  const g = mudouEvento
    ? await comPrazo<ResultadoDoGoogle | null>(sincronizarReuniao(oid, meeting, { criador: req.user?.userId ?? null, quer: google !== false, convidar: convidar_google !== false }), 10_000, null)
    : null;
  const [atual] = await db.select().from(meetingsTable).where(eq(meetingsTable.id, meeting.id));
  // Notifica o cliente sobre a mudança quando solicitado (default: sim).
  const shouldNotify = notify === undefined ? true : Boolean(notify);
  const notified = shouldNotify ? await notifyMeeting(oid, atual ?? meeting, "atualizada", { meet: (atual ?? meeting).googleMeet, semEmail: !!g?.convidou }) : { email: false, whatsapp: false };
  res.json({ ...(atual ?? meeting), notificado: notified, google: g });
});

// ── Delete meeting (and its reminders) ────────────────────────────
router.delete("/meetings/:id", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = toInt(Array.isArray(req.params.id) ? req.params.id[0] : req.params.id);
  if (id === null) { res.status(400).json({ error: "ID inválido" }); return; }
  // Primeiro a reunião (com o alcance), depois os lembretes dela: na ordem
  // inversa, quem não podia apagar a reunião apagava os lembretes do colega.
  const [meeting] = await db.delete(meetingsTable).where(and(eq(meetingsTable.id, id), eq(meetingsTable.ownerId, oid), condDoAlcance(alcance(req), meetingsTable.sellerId))).returning();
  if (!meeting) { res.status(404).json({ error: "Reunião não encontrada" }); return; }
  await db.delete(notificationsTable).where(and(eq(notificationsTable.meetingId, id), eq(notificationsTable.ownerId, oid)));
  // O evento sai do Google Agenda (e o Google avisa o convidado).
  await comPrazo(apagarEvento(oid, meeting).then(() => true).catch(() => false), 10_000, false);
  res.json({ success: true });
});

export default router;
