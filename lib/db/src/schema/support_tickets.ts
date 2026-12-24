import { pgTable, serial, text, integer, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const supportTicketsTable = pgTable("support_tickets", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id"),
  assunto: text("assunto").notNull(),
  mensagem: text("mensagem").notNull(),
  categoria: text("categoria").notNull().default("geral"),
  prioridade: text("prioridade").notNull().default("media"), // baixa | media | alta
  status: text("status").notNull().default("aberto"), // aberto | em_andamento | resolvido
  autor: text("autor").notNull(),
  autorEmail: text("autor_email"),
  resposta: text("resposta"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertSupportTicketSchema = createInsertSchema(supportTicketsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertSupportTicket = z.infer<typeof insertSupportTicketSchema>;
export type SupportTicket = typeof supportTicketsTable.$inferSelect;
