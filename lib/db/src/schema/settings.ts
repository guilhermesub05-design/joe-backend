import { pgTable, serial, text, integer, numeric, boolean, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const settingsTable = pgTable("settings", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id"),
  color: text("color").notNull().default("#2563eb"),
  photo: text("photo"),
  pbiUrl: text("pbi_url"),
  priceStandard: integer("price_standard").notNull().default(199),
  pricePro: integer("price_pro").notNull().default(499),
  plan: text("plan").notNull().default("free"),
  modulesRoleta: boolean("modules_roleta").notNull().default(true),
  modulesPowerbi: boolean("modules_powerbi").notNull().default(true),
  modulesDisparo: boolean("modules_disparo").notNull().default(true),
  modulesAutomacao: boolean("modules_automacao").notNull().default(true),
  wppToken: text("wpp_token"),
  wppPhoneId: text("wpp_phone_id"),
  wppWabaId: text("wpp_waba_id"),
  hubspotToken: text("hubspot_token"),
  metaAdsToken: text("meta_ads_token"),
  googleAdsToken: text("google_ads_token"),
  geminiKey: text("gemini_key"),
  geminiFallbackKey: text("gemini_fallback_key"),
  emailProvider: text("email_provider"),
  emailUser: text("email_user"),
  emailPass: text("email_pass"),
  emailFrom: text("email_from"),
  emailHost: text("email_host"),
  emailPort: integer("email_port"),
  channelsLabel: text("channels_label").notNull().default("Canais"),
  metaMensal: integer("meta_mensal").notNull().default(50000),
  mrr: numeric("mrr", { precision: 15, scale: 2 }).notNull().default("0"),
  custoMarketing: numeric("custo_marketing", { precision: 15, scale: 2 }).notNull().default("5000"),
  metaLeads: integer("meta_leads").notNull().default(0),
  metaReunioes: integer("meta_reunioes").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertSettingsSchema = createInsertSchema(settingsTable).omit({ id: true, updatedAt: true });
export type InsertSettings = z.infer<typeof insertSettingsSchema>;
export type Settings = typeof settingsTable.$inferSelect;
