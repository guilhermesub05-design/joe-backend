import { pgTable, serial, text, integer, boolean, jsonb, timestamp, index } from "drizzle-orm/pg-core";

export type PassoDaSequencia = { dia: number; modelo_id: number };

// A sequência de e-mails (melhorias-66; lib/email-sequencias.ts): uma cadência da equipe — os passos são os modelos
// de e-mail (melhorias-62) e o dia de cada um, contado do início. Para sozinha quando o cliente responde.
export const emailSequenciasTable = pgTable("email_sequencias", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  nome: text("nome").notNull(),
  passos: jsonb("passos").$type<PassoDaSequencia[]>().notNull().default([]),
  ativa: boolean("ativa").notNull().default(true),
  criadoPor: integer("criado_por"),
  criadoPorNome: text("criado_por_nome"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [index("email_sequencias_owner_idx").on(t.ownerId)]);

// Um negócio numa sequência: os passos copiados no início (mudar a sequência depois não muda o que já começou).
export const emailSequenciaLeadsTable = pgTable("email_sequencia_leads", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  sequenciaId: integer("sequencia_id").notNull(),
  nome: text("nome").notNull().default(""),
  passos: jsonb("passos").$type<PassoDaSequencia[]>().notNull().default([]),
  leadId: integer("lead_id").notNull(),
  userId: integer("user_id"),
  sellerId: integer("seller_id"),
  operador: text("operador").notNull().default(""),
  para: text("para").notNull(),
  /** O próximo passo a enviar (0 = o primeiro). */
  passo: integer("passo").notNull().default(0),
  proximoEm: timestamp("proximo_em", { withTimezone: true }),
  /** ativa | enviando | respondida | concluida | parada | falhou */
  status: text("status").notNull().default("ativa"),
  motivo: text("motivo"),
  tentativas: integer("tentativas").notNull().default(0),
  pegoEm: timestamp("pego_em", { withTimezone: true }),
  primeiroAssunto: text("primeiro_assunto"),
  ultimoMessageId: text("ultimo_message_id"),
  ultimoEnvioEm: timestamp("ultimo_envio_em", { withTimezone: true }),
  iniciadoEm: timestamp("iniciado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  index("email_sequencia_leads_fila_idx").on(t.status, t.proximoEm),
  index("email_sequencia_leads_lead_idx").on(t.ownerId, t.leadId),
]);
