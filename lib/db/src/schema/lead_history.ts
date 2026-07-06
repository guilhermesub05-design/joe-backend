import { pgTable, serial, text, integer, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const leadHistoryTable = pgTable("lead_history", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id"),
  leadId: integer("lead_id").notNull(),
  tipo: text("tipo").notNull(), // "nota", "ligacao", "email", "reuniao", "proposta", "contrato", "whatsapp", "estagio"
  titulo: text("titulo").notNull(),
  descricao: text("descricao"),
  operador: text("operador").notNull().default("Sistema"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertLeadHistorySchema = createInsertSchema(leadHistoryTable).omit({ id: true, createdAt: true });
export type InsertLeadHistory = z.infer<typeof insertLeadHistorySchema>;
export type LeadHistory = typeof leadHistoryTable.$inferSelect;
