import { pgTable, serial, text, integer, boolean, timestamp } from "drizzle-orm/pg-core";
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
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertBoardListSchema = createInsertSchema(boardListsTable).omit({ id: true, createdAt: true });
export type InsertBoardList = z.infer<typeof insertBoardListSchema>;
export type BoardList = typeof boardListsTable.$inferSelect;
