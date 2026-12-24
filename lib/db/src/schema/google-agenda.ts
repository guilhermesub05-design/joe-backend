import { pgTable, integer, text, boolean, timestamp, index } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// O Google Agenda de cada pessoa (lib/google-agenda.ts): a autorização que ela
// deu ao JOE para criar os eventos das reuniões, com o link do Meet. Os tokens
// nunca voltam para o navegador; desconectar apaga a linha (e revoga no Google).
// ─────────────────────────────────────────────────────────────────────────────
export const googleAgendaContasTable = pgTable("google_agenda_contas", {
  userId: integer("user_id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  email: text("email"),
  refreshToken: text("refresh_token"),
  accessToken: text("access_token"),
  expiraEm: timestamp("expira_em", { withTimezone: true }),
  ativo: boolean("ativo").notNull().default(true),
  erro: text("erro"),
  conectadoEm: timestamp("conectado_em", { withTimezone: true }).notNull().defaultNow(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [index("google_agenda_contas_owner_idx").on(t.ownerId)],
);
export type GoogleAgendaConta = typeof googleAgendaContasTable.$inferSelect;
