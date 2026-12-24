import { pgTable, serial, integer, text, boolean, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core";
import { proposalsTable } from "./proposals";

// ─────────────────────────────────────────────────────────────────────────────
// O follow-up automático de propostas (lib/followup.ts)
//
// Proposta aberta pelo cliente e não aceita em X dias: o JOE prepara a mensagem
// (WhatsApp ou e-mail) e ela espera a aprovação de alguém da empresa. Uma linha
// por etapa da cadência; sai junto com a proposta.
// ─────────────────────────────────────────────────────────────────────────────
export const propostaFollowupsTable = pgTable("proposta_followups", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  proposalId: integer("proposal_id").notNull().references(() => proposalsTable.id, { onDelete: "cascade" }),
  etapa: integer("etapa").notNull(),
  /** whatsapp | email */
  canal: text("canal").notNull(),
  /** O telefone ou o e-mail do cadastro do negócio. */
  para: text("para").notNull(),
  assunto: text("assunto"),
  mensagem: text("mensagem").notNull(),
  /** aguardando | enviado | descartado | cancelado | erro */
  status: text("status").notNull().default("aguardando"),
  motivo: text("motivo"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  decididoEm: timestamp("decidido_em", { withTimezone: true }),
  decididoPor: text("decidido_por"),
  enviadoEm: timestamp("enviado_em", { withTimezone: true }),
},
(t) => [
  uniqueIndex("proposta_followups_etapa_uq").on(t.proposalId, t.etapa),
  index("proposta_followups_owner_idx").on(t.ownerId, t.status),
],
);

// A cadência de cada empresa. Sem linha: ligado, dias 2 e 5, canal automático.
export const followupConfigTable = pgTable("followup_config", {
  ownerId: integer("owner_id").primaryKey(),
  ativo: boolean("ativo").notNull().default(true),
  /** Dias depois da primeira abertura, por etapa: "2,5". */
  dias: text("dias").notNull().default("2,5"),
  /** auto | whatsapp | email */
  canal: text("canal").notNull().default("auto"),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
});

export type PropostaFollowup = typeof propostaFollowupsTable.$inferSelect;
