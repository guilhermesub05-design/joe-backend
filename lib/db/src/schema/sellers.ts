import { pgTable, serial, text, numeric, integer, timestamp, pgEnum, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const sellerStatusEnum = pgEnum("seller_status", ["online", "busy", "offline"]);

export const sellersTable = pgTable("sellers", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id"),
  name: text("name").notNull(),
  role: text("role").notNull(),
  email: text("email"),
  // O login (users.id) deste cadastro da Equipe (issue #5). Vazio = sem login ligado; o
  // e-mail fica só de reserva para quem ainda não tem o id (lib/vinculo-equipe.ts).
  userId: integer("user_id"),
  status: sellerStatusEnum("status").notNull().default("offline"),
  revenue: numeric("revenue", { precision: 15, scale: 2 }).notNull().default("0"),
  target: numeric("target", { precision: 15, scale: 2 }).notNull().default("15000"),
  commissionRate: numeric("commission_rate", { precision: 5, scale: 2 }).notNull().default("5"),
  discProfile: text("disc_profile"),
  avatar: text("avatar"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  // ── Índices ────────────────────────────────────────────────────────
  // Tabela pequena, mas lida em quase toda tela (Dashboard, Kanban, Ranking,
  // Analytics) — o índice evita varredura repetida a cada request.
  index("sellers_owner_idx").on(t.ownerId),
],
);

export const insertSellerSchema = createInsertSchema(sellersTable).omit({ id: true, createdAt: true });
export type InsertSeller = z.infer<typeof insertSellerSchema>;
export type Seller = typeof sellersTable.$inferSelect;
