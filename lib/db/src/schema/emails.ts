import { pgTable, serial, integer, text, jsonb, timestamp, index } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────
// Os modelos de e-mail da equipe e o "Enviar mais tarde" (melhorias-62;
// lib/emails-agendados.ts). As tabelas nascem no boot (lib/ensure-schema.ts).
// ─────────────────────────────────────────────────────────────────
export const emailModelosTable = pgTable("email_modelos", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  nome: text("nome").notNull(),
  assunto: text("assunto").notNull().default(""),
  corpo: text("corpo").notNull().default(""),
  criadoPor: integer("criado_por"),
  criadoPorNome: text("criado_por_nome"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
});

export const emailAgendadosTable = pgTable("email_agendados", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  userId: integer("user_id"),
  sellerId: integer("seller_id"),
  operador: text("operador"),
  enviarEm: timestamp("enviar_em", { withTimezone: true }).notNull(),
  /** O e-mail inteiro (destinatários, assunto, texto, conversa e anexos em base64); os anexos saem depois do envio. */
  dados: jsonb("dados").notNull(),
  para: text("para").notNull().default(""),
  assunto: text("assunto").notNull().default(""),
  /** agendado | enviando | enviado | falhou | cancelado */
  status: text("status").notNull().default("agendado"),
  erro: text("erro"),
  tentativas: integer("tentativas").notNull().default(0),
  pegoEm: timestamp("pego_em", { withTimezone: true }),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  enviadoEm: timestamp("enviado_em", { withTimezone: true }),
},
(t) => [
  index("email_agendados_fila_idx").on(t.status, t.enviarEm),
  index("email_agendados_owner_idx").on(t.ownerId, t.enviarEm),
]);

// O lembrete de resposta (melhorias-64; lib/email-lembretes.ts): o e-mail para um contato com negócio, se o cliente
// não responder em X dias, vira aviso para o vendedor do negócio e uma tarefa na Agenda.
export const emailLembretesTable = pgTable("email_lembretes", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  leadId: integer("lead_id").notNull(),
  userId: integer("user_id"),
  para: text("para").notNull(),
  assunto: text("assunto").notNull().default(""),
  messageId: text("message_id"),
  dias: integer("dias").notNull(),
  enviadoEm: timestamp("enviado_em", { withTimezone: true }).notNull(),
  venceEm: timestamp("vence_em", { withTimezone: true }).notNull(),
  /** aguardando | conferindo | respondido | avisado | dispensado | cancelado */
  status: text("status").notNull().default("aguardando"),
  pegoEm: timestamp("pego_em", { withTimezone: true }),
  avisadoEm: timestamp("avisado_em", { withTimezone: true }),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  index("email_lembretes_fila_idx").on(t.status, t.venceEm),
  index("email_lembretes_owner_idx").on(t.ownerId, t.status),
]);
