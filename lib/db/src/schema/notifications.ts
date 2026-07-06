import { pgTable, serial, text, integer, boolean, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const notificationsTable = pgTable("notifications", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id"),
  sellerId: integer("seller_id"),
  tipo: text("tipo").notNull().default("info"),
  titulo: text("titulo").notNull(),
  mensagem: text("mensagem"),
  meetingId: integer("meeting_id"),
  lida: boolean("lida").notNull().default(false),
  remindAt: timestamp("remind_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertNotificationSchema = createInsertSchema(notificationsTable).omit({ id: true, createdAt: true });
export type InsertNotification = z.infer<typeof insertNotificationSchema>;
export type Notification = typeof notificationsTable.$inferSelect;
