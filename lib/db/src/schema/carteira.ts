import { pgTable, serial, text, integer, numeric, date, timestamp, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// Carteira (Farming)
//
//   cart_contas     um cliente por negócio ganho (todos, inclusive o histórico
//                   importado): o MRR (o valor do negócio, que já é mensal, e
//                   ajustável), o responsável pela conta, a renovação, o
//                   sentimento, o status (ativo ou cancelado = churn).
//   cart_registros  o histórico de cada conta: contatos, MRR, renovação,
//                   responsável, sentimento, cancelamento.
//   cart_radar      cada rodada do Radar de Upsell & Churn feita pela IA.
// ─────────────────────────────────────────────────────────────────────────────
export const cartContasTable = pgTable("cart_contas", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  leadId: integer("lead_id").notNull(),
  cliente: text("cliente").notNull(),
  contato: text("contato"),
  mrr: numeric("mrr", { precision: 15, scale: 2 }).notNull().default("0"),
  responsavelId: integer("responsavel_id"),
  /** Nulo = automático: o próximo aniversário do ganho. */
  renovacaoEm: date("renovacao_em", { mode: "string" }),
  /** positivo | neutro | negativo */
  sentimento: text("sentimento"),
  /** ativo | cancelado */
  status: text("status").notNull().default("ativo"),
  canceladoEm: timestamp("cancelado_em", { withTimezone: true }),
  motivoCancelamento: text("motivo_cancelamento"),
  ultimoContatoEm: timestamp("ultimo_contato_em", { withTimezone: true }),
  notas: text("notas"),
  ganhoEm: timestamp("ganho_em", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
},
(t) => [
  uniqueIndex("cart_contas_lead_uq").on(t.ownerId, t.leadId),
  index("cart_contas_owner_status_idx").on(t.ownerId, t.status),
],
);

export const cartRegistrosTable = pgTable("cart_registros", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  contaId: integer("conta_id").notNull(),
  /** criada | contato | mrr | responsavel | renovacao | sentimento | status */
  tipo: text("tipo").notNull(),
  canal: text("canal"),
  texto: text("texto").notNull(),
  userId: integer("user_id"),
  userNome: text("user_nome"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  index("cart_registros_conta_idx").on(t.ownerId, t.contaId, t.createdAt),
],
);

export const cartRadarTable = pgTable("cart_radar", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  geradoEm: timestamp("gerado_em", { withTimezone: true }).notNull().defaultNow(),
  geradoPor: integer("gerado_por"),
  geradoPorNome: text("gerado_por_nome"),
  contas: integer("contas").notNull().default(0),
  resultado: jsonb("resultado").notNull(),
},
(t) => [
  index("cart_radar_owner_idx").on(t.ownerId, t.geradoEm),
],
);

export type CartConta = typeof cartContasTable.$inferSelect;
export type CartRegistro = typeof cartRegistrosTable.$inferSelect;
