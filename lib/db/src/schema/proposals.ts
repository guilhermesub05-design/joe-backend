import { pgTable, serial, text, numeric, integer, timestamp, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export interface ProposalAttachment {
  name: string;      // nome do arquivo armazenado no servidor
  filename: string;  // nome original enviado pelo usuário
  url: string;       // caminho para download (/api/uploads/<name>)
  size: number;
  mime: string;
}

export const proposalsTable = pgTable("proposals", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id"),
  leadId: integer("lead_id"),
  titulo: text("titulo").notNull(),
  empresa: text("empresa").notNull(),
  contato: text("contato"),
  tipo: text("tipo").notNull().default("proposta"), // "proposta" | "contrato"
  status: text("status").notNull().default("rascunho"), // "rascunho" | "enviado" | "aprovado" | "rejeitado"
  valor: numeric("valor", { precision: 15, scale: 2 }).default("0"),
  validade: text("validade"),
  conteudo: text("conteudo"),
  observacoes: text("observacoes"),
  attachments: jsonb("attachments").$type<ProposalAttachment[]>().default([]),
  operador: text("operador").notNull().default("Admin"),
  // O link da proposta para o cliente (/proposta/<token>): quem abre e quando.
  linkToken: text("link_token"),
  aberturas: integer("aberturas").notNull().default(0),
  abertaEm: timestamp("aberta_em", { withTimezone: true }),
  ultimaAberturaEm: timestamp("ultima_abertura_em", { withTimezone: true }),
  avisoAberturaEm: timestamp("aviso_abertura_em", { withTimezone: true }),
  /** A cobrança pelo Asaas da empresa quando o cliente aceitar: "unica" (padrão) ou "mensal" (assinatura). */
  cobrancaCiclo: text("cobranca_ciclo"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
},
(t) => [
  // ── Índices ────────────────────────────────────────────────────────
  // Lista de propostas e contratos: filtra por dono, ordena por data.
  index("proposals_owner_idx").on(t.ownerId, t.createdAt),
  uniqueIndex("proposals_link_token_uq").on(t.linkToken),
],
);

// O aceite da proposta pelo cliente, pelo link (melhorias-31): a prova de quem aceitou,
// quando, de onde (IP e navegador) e o quê (o documento e o código dele, SHA-256). Um por
// proposta; depois do aceite, o que foi aceito não muda (routes/proposals.ts).
export const propostaAceitesTable = pgTable("proposta_aceites", {
  id: serial("id").primaryKey(),
  proposalId: integer("proposal_id").notNull().references(() => proposalsTable.id, { onDelete: "cascade" }),
  ownerId: integer("owner_id").notNull(),
  nome: text("nome").notNull(),
  email: text("email").notNull(),
  cpf: text("cpf").notNull(), // os 11 dígitos; nas telas, só o miolo
  ip: text("ip"),
  navegador: text("navegador"), // o User-Agent de quem aceitou
  codigo: text("codigo").notNull(), // SHA-256 (hex) do documento aceito
  documento: jsonb("documento").notNull(),
  aceitoEm: timestamp("aceito_em", { withTimezone: true }).notNull().defaultNow(),
  emailClienteEm: timestamp("email_cliente_em", { withTimezone: true }),
  emailVendedorEm: timestamp("email_vendedor_em", { withTimezone: true }),
},
(t) => [
  uniqueIndex("proposta_aceites_proposta_uq").on(t.proposalId),
  index("proposta_aceites_owner_idx").on(t.ownerId, t.aceitoEm),
],
);
export type PropostaAceite = typeof propostaAceitesTable.$inferSelect;

export const insertProposalSchema = createInsertSchema(proposalsTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertProposal = z.infer<typeof insertProposalSchema>;
export type Proposal = typeof proposalsTable.$inferSelect;
