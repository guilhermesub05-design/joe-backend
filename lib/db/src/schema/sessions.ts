import { pgTable, text, integer, timestamp, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const sessionsTable = pgTable("sessions", {
  token: text("token").primaryKey(),
  userId: integer("user_id").notNull(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  role: text("role").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  // Reautenticação do Master Admin (o "sudo" do Command Center): até quando
  // esta sessão pode fazer ações sensíveis — revelar ou trocar uma chave,
  // forçar logout, mudar plano à mão, apagar os dados de uma empresa. Vale
  // poucos minutos depois de redigitar a senha e o código do app.
  elevadoAte: timestamp("elevado_ate", { withTimezone: true }),
},
(t) => [
  // ── Índices ────────────────────────────────────────────────────────
  // O token é chave primária (login já é rápido). Falta índice para revogar
  // todas as sessões de um usuário e para a limpeza periódica por validade.
  index("sessions_user_idx").on(t.userId),
  index("sessions_expires_idx").on(t.expiresAt),
],
);

export const insertSessionSchema = createInsertSchema(sessionsTable).omit({ createdAt: true });
export type InsertSession = z.infer<typeof insertSessionSchema>;
export type Session = typeof sessionsTable.$inferSelect;
