import { pgTable, serial, integer, text, numeric, timestamp, index } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// Os fechamentos de comissão já enviados (routes/commissions.ts)
//
// Uma linha por envio que chegou a alguém. É o que deixa a tela dizer "o
// fechamento de setembro já foi enviado em 01/10 para financeiro@... por
// Roberto" — antes de alguém mandar de novo sem saber, e o financeiro pagar
// duas vezes.
// ─────────────────────────────────────────────────────────────────────────────
export const comissaoEnviosTable = pgTable("comissao_envios", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  inicio: text("inicio").notNull(), // AAAA-MM-DD
  fim: text("fim").notNull(),
  para: text("para").notNull().default(""), // os e-mails e números que receberam
  totalComissao: numeric("total_comissao", { precision: 15, scale: 2 }).notNull().default("0"),
  qtdVendas: integer("qtd_vendas").notNull().default(0),
  enviadoPor: text("enviado_por").notNull().default(""),
  enviadoPorId: integer("enviado_por_id"),
  enviadoEm: timestamp("enviado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  index("comissao_envios_periodo_idx").on(t.ownerId, t.inicio, t.fim),
],
);

export type ComissaoEnvio = typeof comissaoEnviosTable.$inferSelect;
