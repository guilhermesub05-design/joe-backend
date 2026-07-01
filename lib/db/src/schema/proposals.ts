import { pgTable, serial, text, numeric, integer, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const proposalsTable = pgTable("proposals", {
  id: serial("id").primaryKey(),
  leadId: integer("lead_id"),
  titulo: text("titulo").notNull(),
  empresa: text("empresa").notNull(),
  contato: text("contato"),
  tipo: text("tipo").notNull().default("proposta"), // "proposta" | "contrato"
  status: text("status").notNull().default("rascunho"), // "rascunho" | "enviado" | "aprovado" | "rejeitado"
  valor: numeric("valor", { precision: 15, scale: 2 }).default("0"),
  validade: text("validade"),
  conteudo: text("conteudo"),
  observacoes: text("observacoes"),
  operador: text("operador").notNull().default("Admin"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertProposalSchema = createInsertSchema(proposalsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertProposal = z.infer<typeof insertProposalSchema>;
export type Proposal = typeof proposalsTable.$inferSelect;
