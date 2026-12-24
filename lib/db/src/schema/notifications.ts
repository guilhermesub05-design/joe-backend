import { pgTable, serial, text, integer, boolean, timestamp, index, jsonb } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const notificationsTable = pgTable("notifications", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id"),
  sellerId: integer("seller_id"),
  tipo: text("tipo").notNull().default("info"),
  titulo: text("titulo").notNull(),
  mensagem: text("mensagem"),
  meetingId: integer("meeting_id"),
  lida: boolean("lida").notNull().default(false),
  // Só a diretoria (diretor e Master Admin) vê: o pedido de upgrade que o
  // gestor manda ao esbarrar num cadeado (routes/plano.ts). O vendedor e o
  // gestor não leem, nem marcam como lida.
  paraDiretoria: boolean("para_diretoria").notNull().default(false),
  remindAt: timestamp("remind_at", { withTimezone: true }),
  // Para onde o aviso leva ao tocar ({ aba, lead, conversa }): o sino e o celular.
  dados: jsonb("dados").$type<{ aba?: string; lead?: number; conversa?: string; proposta?: number }>(),
  // Quando foi para os celulares (lib/push.ts). Nulo: ainda não foi — o lembrete
  // agendado (remind_at) vai quando chegar a hora.
  pushEm: timestamp("push_em", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  // ── Índices ────────────────────────────────────────────────────────
  // O sino é consultado em intervalo curto por cada usuário logado — é das
  // consultas mais frequentes do app inteiro, mesmo sem ninguém clicar.
  index("notifications_owner_idx").on(t.ownerId, t.createdAt),
  index("notifications_seller_idx").on(t.sellerId, t.createdAt),
],
);

export const insertNotificationSchema = createInsertSchema(notificationsTable).omit({ id: true, createdAt: true });
export type InsertNotification = z.infer<typeof insertNotificationSchema>;
export type Notification = typeof notificationsTable.$inferSelect;
