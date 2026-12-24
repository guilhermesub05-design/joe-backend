import { pgTable, serial, text, integer, boolean, timestamp, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

// Colunas (listas) customizáveis do Kanban — estilo Trello. Cada portal (owner)
// tem seu próprio conjunto de listas, que podem ser renomeadas, recoloridas,
// reordenadas, criadas e removidas livremente.
export const boardListsTable = pgTable("board_lists", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id"),
  title: text("title").notNull(),
  color: text("color").notNull().default("#00e5ff"),
  position: integer("position").notNull().default(0),
  // Marca a lista como "ganho/fechado" — usada pelas métricas (win rate, receita).
  isWon: boolean("is_won").notNull().default(false),
  // Marca a lista como "perdido" — dispara a captura do motivo da perda no
  // frontend e alimenta o gráfico de Motivos de Perda. Mutuamente exclusiva
  // com is_won na prática (o backend desliga uma ao ligar a outra).
  isLost: boolean("is_lost").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  // ── Índices ────────────────────────────────────────────────────────
  // Lida junto com os leads em toda montagem de Kanban e de Analytics.
  index("board_lists_owner_idx").on(t.ownerId),
],
);

export const insertBoardListSchema = createInsertSchema(boardListsTable).omit({ id: true, createdAt: true });
export type InsertBoardList = z.infer<typeof insertBoardListSchema>;
export type BoardList = typeof boardListsTable.$inferSelect;
