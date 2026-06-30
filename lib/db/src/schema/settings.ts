import { pgTable, serial, text, integer, boolean, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const settingsTable = pgTable("settings", {
  id: serial("id").primaryKey(),
  color: text("color").notNull().default("#0ea5e9"),
  photo: text("photo"),
  pbiUrl: text("pbi_url"),
  priceStandard: integer("price_standard").notNull().default(199),
  pricePro: integer("price_pro").notNull().default(499),
  modulesRoleta: boolean("modules_roleta").notNull().default(true),
  modulesPowerbi: boolean("modules_powerbi").notNull().default(true),
  modulesDisparo: boolean("modules_disparo").notNull().default(true),
  modulesAutomacao: boolean("modules_automacao").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertSettingsSchema = createInsertSchema(settingsTable).omit({ id: true, updatedAt: true });
export type InsertSettings = z.infer<typeof insertSettingsSchema>;
export type Settings = typeof settingsTable.$inferSelect;
