import { pgTable, integer, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// A captura de leads dos ANÚNCIOS (routes/anuncios.ts): o endereço de cada
// empresa (com a chave dela) que recebe os leads do Meta pelo Zapier/Make/n8n,
// do formulário de leads do Google Ads e do RD Station. Trocar a chave desliga
// os endereços antigos.
// ─────────────────────────────────────────────────────────────────────────────
export const capturaAnunciosTable = pgTable("captura_anuncios", {
  ownerId: integer("owner_id").primaryKey(),
  chave: text("chave").notNull(),
  total: integer("total").notNull().default(0),
  ultimoEm: timestamp("ultimo_em", { withTimezone: true }),
  ultimoOrigem: text("ultimo_origem"),
  ultimoTesteEm: timestamp("ultimo_teste_em", { withTimezone: true }),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [uniqueIndex("captura_anuncios_chave_uk").on(t.chave)],
);
export type CapturaAnuncios = typeof capturaAnunciosTable.$inferSelect;
