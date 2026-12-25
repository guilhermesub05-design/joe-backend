import { pgTable, serial, text, integer, numeric, boolean, date, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// Marketing & Tráfego
//
//   mkt_campanhas  as campanhas de anúncio da empresa (Google Ads, Meta Ads…),
//                  cada uma com a sua utm_campaign: é ela que liga os leads
//                  (leads.utm_campaign) ao dinheiro gasto.
//   mkt_gastos     quanto foi gasto em cada campanha, por dia — lançado à mão
//                  ou importado do CSV que o Google Ads e o Meta Ads exportam.
//                  Reimportar o mesmo dia SUBSTITUI o valor (chave única), não
//                  soma duas vezes.
// ─────────────────────────────────────────────────────────────────────────────
export const mktCampanhasTable = pgTable("mkt_campanhas", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  nome: text("nome").notNull(),
  /** google_ads | meta_ads | linkedin_ads | tiktok_ads | outro */
  canal: text("canal").notNull(),
  /** Minúsculas, sem espaço: a chave que casa com leads.utm_campaign. */
  utmCampaign: text("utm_campaign").notNull(),
  ativa: boolean("ativa").notNull().default(true),
  criadoPor: integer("criado_por"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
},
(t) => [
  uniqueIndex("mkt_campanhas_utm_uq").on(t.ownerId, t.utmCampaign),
],
);

export const mktGastosTable = pgTable("mkt_gastos", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  campanhaId: integer("campanha_id").notNull(),
  data: date("data", { mode: "string" }).notNull(),
  valor: numeric("valor", { precision: 15, scale: 2 }).notNull(),
  /** manual | csv */
  origem: text("origem").notNull(),
  /** No CSV: "csv:<campanha>:<dia>" — o mesmo dia reimportado substitui (índice único parcial em ensure-schema). */
  chave: text("chave"),
  criadoPor: integer("criado_por"),
  criadoPorNome: text("criado_por_nome"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  index("mkt_gastos_owner_data_idx").on(t.ownerId, t.data),
  index("mkt_gastos_owner_campanha_idx").on(t.ownerId, t.campanhaId),
],
);

export type MktCampanha = typeof mktCampanhasTable.$inferSelect;
export type MktGasto = typeof mktGastosTable.$inferSelect;
