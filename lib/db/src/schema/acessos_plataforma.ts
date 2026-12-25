import { pgTable, serial, integer, text, timestamp, index } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// Quando o Master Admin entra na empresa de um cliente (lib/acessos-plataforma.ts)
//
// Uma linha por visita: da primeira à última requisição, com até 30 minutos de
// intervalo entre elas. Guarda o que foi visto (as áreas do app) e quantas
// alterações foram feitas — não o conteúdo. É o que o diretor do cliente vê em
// Usuários & Acessos → "Acessos do suporte JOE", e o que entra no resumo da
// semana: o suporte entra para resolver, e o cliente sabe quando e onde.
// ─────────────────────────────────────────────────────────────────────────────
export const acessosPlataformaTable = pgTable("acessos_plataforma", {
  id: serial("id").primaryKey(),
  empresaId: integer("empresa_id").notNull(),
  userId: integer("user_id").notNull(),
  /** O nome de quem entrou, como estava no dia. */
  nome: text("nome").notNull(),
  inicio: timestamp("inicio", { withTimezone: true }).notNull().defaultNow(),
  fim: timestamp("fim", { withTimezone: true }).notNull().defaultNow(),
  leituras: integer("leituras").notNull().default(0),
  alteracoes: integer("alteracoes").notNull().default(0),
  /** As áreas vistas (JSON): ["Kanban", "Contatos"]. */
  areas: text("areas").notNull().default("[]"),
  /** As áreas em que algo foi alterado (JSON). */
  areasAlteradas: text("areas_alteradas").notNull().default("[]"),
},
(t) => [index("acessos_plataforma_empresa_idx").on(t.empresaId, t.fim)],
);

export type AcessoDaPlataforma = typeof acessosPlataformaTable.$inferSelect;
