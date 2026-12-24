import { pgTable, serial, text, integer, boolean, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const privateMessagesTable = pgTable("private_messages", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id"),
  fromUser: text("from_user").notNull(),
  toUser: text("to_user").notNull(),
  text: text("text").notNull(),
  lida: boolean("lida").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertPrivateMessageSchema = createInsertSchema(privateMessagesTable).omit({ id: true, createdAt: true });
export type InsertPrivateMessage = z.infer<typeof insertPrivateMessageSchema>;
export type PrivateMessage = typeof privateMessagesTable.$inferSelect;
