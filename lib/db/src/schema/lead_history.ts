import { pgTable, serial, text, integer, timestamp, index } from "drizzle-orm/pg-core";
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
},
(t) => [
  // ── Índices ────────────────────────────────────────────────────────
  // A consulta quente é a Timeline: histórico DESTE lead, mais recente
  // primeiro. lead_id é bem seletivo, então ele vem na frente. O segundo
  // índice atende os relatórios, que varrem o histórico do portal inteiro.
  index("lead_history_lead_idx").on(t.leadId, t.createdAt),
  index("lead_history_owner_idx").on(t.ownerId, t.createdAt),
],
);

export const insertLeadHistorySchema = createInsertSchema(leadHistoryTable).omit({ id: true, createdAt: true });
export type InsertLeadHistory = z.infer<typeof insertLeadHistorySchema>;
export type LeadHistory = typeof leadHistoryTable.$inferSelect;
