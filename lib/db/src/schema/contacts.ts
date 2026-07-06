import { pgTable, serial, text, integer, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const contactsTable = pgTable("contacts", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id"),
  empresa: text("empresa").notNull(),
  nome: text("nome"),
  email: text("email"),
  telefone: text("telefone"),
  documento: text("documento"),
  cargo: text("cargo"),
  segmento: text("segmento"),
  endereco: text("endereco"),
  observacoes: text("observacoes"),
  sellerId: integer("seller_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertContactSchema = createInsertSchema(contactsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertContact = z.infer<typeof insertContactSchema>;
export type Contact = typeof contactsTable.$inferSelect;
