import { pgTable, serial, text, integer, bigint, numeric, timestamp, primaryKey, uniqueIndex, index } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// Os créditos de IA de cada empresa (melhorias-50) — lib/ia-carteira.ts
//
// Dois saldos, em tokens (o que os provedores cobram):
//   · o do PLANO: a cota do mês do plano (Standard 1 milhão, Pro 2,5 milhões…),
//     que renova no dia 1º (calendário de Brasília). Guardamos o que já foi
//     USADO dela no ciclo, e não o saldo: trocar de plano no meio do mês ajusta
//     a cota na hora, sem conta de proporção;
//   · o AVULSO: o que a empresa comprou (Pix), que não expira e só é usado
//     quando a cota do plano acaba.
// O consumo de cada dia fica somado em ia_consumo_empresa; as compras, em
// ia_recargas (uma linha por cobrança, única pelo id do pagamento no Asaas).
// ─────────────────────────────────────────────────────────────────────────────
export const iaCarteirasTable = pgTable("ia_carteiras", {
  ownerId: integer("owner_id").primaryKey(),
  /** AAAA-MM (Brasília): o ciclo do usado_plano. Virou o mês, zera. */
  ciclo: text("ciclo").notNull(),
  usadoPlano: bigint("usado_plano", { mode: "number" }).notNull().default(0),
  /** Tudo o que a empresa gastou no ciclo (da cota do plano e do avulso). */
  consumidoCiclo: bigint("consumido_ciclo", { mode: "number" }).notNull().default(0),
  saldoAvulso: bigint("saldo_avulso", { mode: "number" }).notNull().default(0),
  /** O cliente no Asaas (para a próxima recarga não pedir CPF/CNPJ de novo). */
  clienteGateway: text("cliente_gateway"),
  /** Quando o aviso de 90% saiu neste ciclo (um aviso por ciclo). */
  // Issue #7: o aviso dos 80% (a coluna guarda o nome de quando era aos 90%) e o dos 100%, uma vez por mês cada.
  alerta90Em: timestamp("alerta90_em", { withTimezone: true }),
  alerta100Em: timestamp("alerta100_em", { withTimezone: true }),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
});

export const iaRecargasTable = pgTable("ia_recargas", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  tokens: bigint("tokens", { mode: "number" }).notNull(),
  valorCentavos: integer("valor_centavos").notNull(),
  /** pendente | paga | cancelada */
  status: text("status").notNull().default("pendente"),
  pagamentoGateway: text("pagamento_gateway"),
  pixPayload: text("pix_payload"),
  pixExpiraEm: text("pix_expira_em"),
  criadoPor: integer("criado_por"),
  criadoPorNome: text("criado_por_nome"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  pagoEm: timestamp("pago_em", { withTimezone: true }),
},
(t) => [
  uniqueIndex("ia_recargas_pagamento_uq").on(t.pagamentoGateway),
  index("ia_recargas_owner_idx").on(t.ownerId, t.criadoEm),
],
);

export const iaConsumoEmpresaTable = pgTable("ia_consumo_empresa", {
  ownerId: integer("owner_id").notNull(),
  /** AAAA-MM-DD (Brasília) */
  dia: text("dia").notNull(),
  chamadas: integer("chamadas").notNull().default(0),
  tokens: bigint("tokens", { mode: "number" }).notNull().default(0),
  // Issue #7: a entrada, a saída e o custo em dólar (pelo preço do modelo no Command Center, na hora da chamada).
  entrada: bigint("entrada", { mode: "number" }).notNull().default(0),
  saida: bigint("saida", { mode: "number" }).notNull().default(0),
  custoUsd: numeric("custo_usd", { precision: 14, scale: 6 }).notNull().default("0"),
},
(t) => [
  primaryKey({ columns: [t.ownerId, t.dia] }),
],
);

export type IaCarteira = typeof iaCarteirasTable.$inferSelect;
export type IaRecarga = typeof iaRecargasTable.$inferSelect;
