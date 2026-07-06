import { pgTable, serial, text, integer, timestamp, pgEnum } from "drizzle-orm/pg-core";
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
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertMeetingSchema = createInsertSchema(meetingsTable).omit({ id: true, createdAt: true });
export type InsertMeeting = z.infer<typeof insertMeetingSchema>;
export type Meeting = typeof meetingsTable.$inferSelect;
