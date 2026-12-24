import { pgTable, serial, text, integer, boolean, timestamp, pgEnum, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const meetingStatusEnum = pgEnum("meeting_status", ["agendada", "concluida", "cancelada"]);

export const meetingsTable = pgTable("meetings", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id"),
  leadId: integer("lead_id"),
  sellerId: integer("seller_id"),
  titulo: text("titulo").notNull(),
  descricao: text("descricao"),
  local: text("local"),
  scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
  reminderMinutes: integer("reminder_minutes").notNull().default(30),
  status: meetingStatusEnum("status").notNull().default("agendada"),
  /** Quanto dura (o fim do evento no Google Agenda). */
  duracaoMinutos: integer("duracao_minutos").notNull().default(60),
  /** O evento no Google Agenda de quem atende (lib/google-agenda.ts). */
  googleEventoId: text("google_evento_id"),
  googleMeet: text("google_meet"),
  /** De quem é a agenda do evento (users.id). */
  googleConta: integer("google_conta"),
  googleConvidou: boolean("google_convidou").notNull().default(false),
  googleErro: text("google_erro"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  // ── Índices ────────────────────────────────────────────────────────
  // A Agenda ordena por scheduled_at (próximas ou passadas), não por created_at.
  index("meetings_owner_idx").on(t.ownerId, t.scheduledAt),
],
);

export const insertMeetingSchema = createInsertSchema(meetingsTable).omit({ id: true, createdAt: true });
export type InsertMeeting = z.infer<typeof insertMeetingSchema>;
export type Meeting = typeof meetingsTable.$inferSelect;
