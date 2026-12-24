import { pgTable, serial, integer, text, numeric, timestamp, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const salesTable = pgTable("sales", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id"),
  sellerId: integer("seller_id").notNull(),
  sellerName: text("seller_name").notNull(),
  productId: integer("product_id"),
  productName: text("product_name"),
  quantity: integer("quantity").notNull().default(1),
  value: numeric("value", { precision: 15, scale: 2 }).notNull().default("0"),
  commissionRate: numeric("commission_rate", { precision: 5, scale: 2 }).notNull().default("0"),
  commissionValue: numeric("commission_value", { precision: 15, scale: 2 }).notNull().default("0"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  // ── Índices ────────────────────────────────────────────────────────
  // Comissões filtram por dono e faixa de data; a tela do vendedor filtra por
  // seller_id. São dois caminhos de acesso diferentes, dois índices.
  index("sales_owner_data_idx").on(t.ownerId, t.createdAt),
  index("sales_seller_idx").on(t.sellerId, t.createdAt),
],
);

export const insertSaleSchema = createInsertSchema(salesTable).omit({ id: true, createdAt: true });
export type InsertSale = z.infer<typeof insertSaleSchema>;
export type Sale = typeof salesTable.$inferSelect;
