import { pgTable, serial, text, integer, timestamp, boolean, jsonb } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const supportTicketsTable = pgTable("support_tickets", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id"),
  assunto: text("assunto").notNull(),
  mensagem: text("mensagem").notNull(),
  categoria: text("categoria").notNull().default("geral"),
  prioridade: text("prioridade").notNull().default("media"), // baixa | media | alta | critica
  status: text("status").notNull().default("aberto"), // aberto | em_andamento | aguardando_cliente | resolvido
  autor: text("autor").notNull(),
  autorEmail: text("autor_email"),
  resposta: text("resposta"),
  // Issue #12 (B10): canal, SLA e fila.
  canal: text("canal").notNull().default("app"), // app | site
  planoSla: text("plano_sla"), // starter | essential | custom | pro | scale
  responderAte: timestamp("responder_ate", { withTimezone: true }),
  resolverAte: timestamp("resolver_ate", { withTimezone: true }),
  respondidoEm: timestamp("respondido_em", { withTimezone: true }),
  resolvidoEm: timestamp("resolvido_em", { withTimezone: true }),
  pausadoEm: timestamp("pausado_em", { withTimezone: true }),
  /** Horas (úteis ou corridas) que faltavam para resolver quando o relógio pausou. */
  restanteH: text("restante_h"),
  responsavelId: integer("responsavel_id"),
  responsavelNome: text("responsavel_nome"),
  alertas: jsonb("alertas").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const supportMensagensTable = pgTable("support_mensagens", {
  id: serial("id").primaryKey(),
  ticketId: integer("ticket_id").notNull(),
  autor: text("autor").notNull(),
  autorEmail: text("autor_email"),
  doSuporte: boolean("do_suporte").notNull().default(false),
  texto: text("texto").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export type SupportMensagem = typeof supportMensagensTable.$inferSelect;

export const insertSupportTicketSchema = createInsertSchema(supportTicketsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertSupportTicket = z.infer<typeof insertSupportTicketSchema>;
export type SupportTicket = typeof supportTicketsTable.$inferSelect;
