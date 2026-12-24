import { pgTable, serial, integer, text, boolean, numeric, date, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core";
import { proposalsTable } from "./proposals";

// ─────────────────────────────────────────────────────────────────────────────
// A cobrança da proposta aceita pelo Asaas DA EMPRESA (lib/asaas-empresa.ts)
//
// Não confundir com a cobrança da assinatura do JOE (assinaturas, lib/asaas.ts):
// aqui cada empresa conecta a PRÓPRIA conta do Asaas e cobra os clientes dela.
//
//   asaas_contas        a conta de cada empresa: a chave da API (nunca sai do
//                       servidor), o aviso (webhook) que o JOE criou nela e os
//                       ajustes (gerar no aceite, vencimento, mandar no WhatsApp).
//   proposta_cobrancas  a cobrança de uma proposta: única (um pagamento) ou
//                       mensal (uma assinatura no Asaas) — uma por proposta.
//   asaas_pagamentos    cada pagamento do Asaas dessa cobrança (na mensal, um
//                       por mês), ligado à receita do Financeiro.
// ─────────────────────────────────────────────────────────────────────────────
export const asaasContasTable = pgTable("asaas_contas", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  /** A chave da API da conta da empresa: nunca volta para o navegador. */
  apiKey: text("api_key"),
  /** producao | sandbox (pelo começo da chave). */
  ambiente: text("ambiente").notNull().default("producao"),
  contaNome: text("conta_nome"),
  /** O pedaço do endereço do aviso: /api/webhooks/asaas/empresa/<chave>. */
  chave: text("chave").notNull(),
  /** O token que o Asaas manda em cada aviso (cabeçalho asaas-access-token). */
  webhookToken: text("webhook_token").notNull(),
  webhookId: text("webhook_id"),
  webhookErro: text("webhook_erro"),
  ativo: boolean("ativo").notNull().default(false),
  /** Gerar a cobrança sozinho quando o cliente aceita pelo link. */
  auto: boolean("auto").notNull().default(true),
  vencimentoDias: integer("vencimento_dias").notNull().default(3),
  /** Mandar o link de pagamento no WhatsApp do cliente. */
  enviarWhatsapp: boolean("enviar_whatsapp").notNull().default(true),
  ultimoAvisoEm: timestamp("ultimo_aviso_em", { withTimezone: true }),
  conectadoEm: timestamp("conectado_em", { withTimezone: true }),
  conectadoPor: text("conectado_por"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  uniqueIndex("asaas_contas_owner_uk").on(t.ownerId),
  uniqueIndex("asaas_contas_chave_uk").on(t.chave),
],
);

export const propostaCobrancasTable = pgTable("proposta_cobrancas", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  proposalId: integer("proposal_id").notNull().references(() => proposalsTable.id, { onDelete: "cascade" }),
  /** unica | mensal */
  ciclo: text("ciclo").notNull().default("unica"),
  /** gerando | aguardando | paga | vencida | cancelada | estornada | erro */
  status: text("status").notNull().default("gerando"),
  pagadorNome: text("pagador_nome"),
  /** CPF (11) ou CNPJ (14), sem pontuação. */
  pagadorDocumento: text("pagador_documento"),
  pagadorEmail: text("pagador_email"),
  pagadorTelefone: text("pagador_telefone"),
  asaasCliente: text("asaas_cliente"),
  asaasPagamento: text("asaas_pagamento"),
  asaasAssinatura: text("asaas_assinatura"),
  valor: numeric("valor", { precision: 15, scale: 2 }).notNull(),
  vencimento: date("vencimento", { mode: "string" }),
  /** A fatura do Asaas (Pix, boleto ou cartão) do pagamento em aberto (ou do último). */
  link: text("link"),
  erro: text("erro"),
  enviadoWhatsappEm: timestamp("enviado_whatsapp_em", { withTimezone: true }),
  enviadoEmailEm: timestamp("enviado_email_em", { withTimezone: true }),
  criadoPor: text("criado_por"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  uniqueIndex("proposta_cobrancas_proposta_uq").on(t.proposalId),
  index("proposta_cobrancas_owner_idx").on(t.ownerId, t.status),
],
);

export const asaasPagamentosTable = pgTable("asaas_pagamentos", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  cobrancaId: integer("cobranca_id").notNull().references(() => propostaCobrancasTable.id, { onDelete: "cascade" }),
  /** O id do pagamento no Asaas (pay_...). */
  asaasId: text("asaas_id").notNull(),
  /** O status do Asaas: PENDING, RECEIVED, CONFIRMED, OVERDUE, REFUNDED... */
  status: text("status").notNull(),
  valor: numeric("valor", { precision: 15, scale: 2 }).notNull(),
  valorLiquido: numeric("valor_liquido", { precision: 15, scale: 2 }),
  vencimento: date("vencimento", { mode: "string" }),
  pagoEm: date("pago_em", { mode: "string" }),
  /** Como pagou: PIX, BOLETO, CREDIT_CARD... */
  forma: text("forma"),
  link: text("link"),
  /** A receita no Financeiro (fin_lancamentos). */
  lancamentoId: integer("lancamento_id"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  uniqueIndex("asaas_pagamentos_asaas_uq").on(t.ownerId, t.asaasId),
  index("asaas_pagamentos_cobranca_idx").on(t.cobrancaId),
],
);

export type AsaasConta = typeof asaasContasTable.$inferSelect;
export type PropostaCobranca = typeof propostaCobrancasTable.$inferSelect;
export type AsaasPagamento = typeof asaasPagamentosTable.$inferSelect;
