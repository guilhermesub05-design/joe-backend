import { pgTable, serial, integer, text, jsonb, timestamp } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// A lápide de uma empresa apagada (lib/apagar-empresa.ts)
//
// Quando os dados de uma empresa são apagados a pedido (LGPD), sobra só isto:
// qual empresa era, quando, por quem, o motivo e quantas linhas saíram de cada
// tabela — a prova de que o pedido foi cumprido, sem guardar dado pessoal
// nenhum da empresa apagada.
// ─────────────────────────────────────────────────────────────────────────────
export const empresasApagadasTable = pgTable("empresas_apagadas", {
  id: serial("id").primaryKey(),
  empresaId: integer("empresa_id").notNull(),
  nome: text("nome").notNull(),
  motivo: text("motivo"),
  linhas: jsonb("linhas").notNull(),
  apagadaPor: text("apagada_por").notNull(),
  apagadaEm: timestamp("apagada_em", { withTimezone: true }).notNull().defaultNow(),
});

export type EmpresaApagada = typeof empresasApagadasTable.$inferSelect;
