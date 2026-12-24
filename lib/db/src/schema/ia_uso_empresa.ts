import { pgTable, text, integer, timestamp, primaryKey } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// As perguntas que cada empresa fez ao Agente JOE no mês usando a IA da
// PLATAFORMA (a chave do JOE). É o que o limite do plano vigia (lib/ia-limite.ts):
// Gratuito 30, Standard 300, Pro 1.000 por mês. Empresa que conectou a própria
// IA não entra aqui — a conta dela é dela. Renova no dia 1º (calendário de Brasília).
// ─────────────────────────────────────────────────────────────────────────────
export const iaUsoEmpresaTable = pgTable("ia_uso_empresa", {
  mes: text("mes").notNull(), // AAAA-MM, calendário de Brasília
  ownerId: integer("owner_id").notNull(),
  perguntas: integer("perguntas").notNull().default(0),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  primaryKey({ columns: [t.mes, t.ownerId] }),
],
);

export type IaUsoEmpresa = typeof iaUsoEmpresaTable.$inferSelect;
