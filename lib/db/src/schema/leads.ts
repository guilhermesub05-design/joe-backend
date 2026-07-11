import { pgTable, serial, text, numeric, integer, timestamp, pgEnum } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const estagioEnum = pgEnum("estagio", ["prospeccao", "qualificado", "negociacao", "ganho"]);

export const leadsTable = pgTable("leads", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id"),
  nome: text("nome").notNull(),
  empresa: text("empresa").notNull(),
  email: text("email"),
  telefone: text("telefone"),
  valor: numeric("valor", { precision: 15, scale: 2 }).notNull().default("0"),
  score: integer("score").notNull().default(70),
  estagio: estagioEnum("estagio").notNull().default("prospeccao"),
  // Kanban estilo Trello: lista (coluna) e ordem do card dentro da lista.
  listId: integer("list_id"),
  position: integer("position").notNull().default(0),
  segmento: text("segmento"),
  faturamento: text("faturamento"),
  decisor: text("decisor"),
  sellerId: integer("seller_id"),
  contactId: integer("contact_id"),
  dataCriacao: timestamp("data_criacao", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertLeadSchema = createInsertSchema(leadsTable).omit({ id: true, dataCriacao: true, updatedAt: true });
export type InsertLead = z.infer<typeof insertLeadSchema>;
export type Lead = typeof leadsTable.$inferSelect;
