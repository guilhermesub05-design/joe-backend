import { pgTable, serial, integer, text, jsonb, boolean, bigint, timestamp, index } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// Produtos › Serviços (routes/servicos.ts, lib/servicos-regras.ts): o preço por
// m² a partir dos custos do prestador. Os custos da empresa (preenchidos uma
// vez), o catálogo de serviços e cada orçamento calculado — este com a foto de
// tudo o que entrou na conta (custos, serviço, taxas e a versão da fórmula),
// para a auditoria refazer o número mesmo depois que os custos mudarem.
// ─────────────────────────────────────────────────────────────────────────────
export const servicosConfigTable = pgTable("servicos_config", {
  ownerId: integer("owner_id").primaryKey(),
  config: jsonb("config").notNull(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
  atualizadoPor: text("atualizado_por"),
});

export const servicosTable = pgTable("servicos", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  nome: text("nome").notNull(),
  dados: jsonb("dados").notNull(),
  ativo: boolean("ativo").notNull().default(true),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [index("servicos_owner_idx").on(t.ownerId)],
);

export const servicoOrcamentosTable = pgTable("servico_orcamentos", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  servicoId: integer("servico_id").references(() => servicosTable.id, { onDelete: "set null" }),
  servicoNome: text("servico_nome").notNull(),
  cliente: text("cliente"),
  pedido: jsonb("pedido").notNull(),
  snapshot: jsonb("snapshot").notNull(),
  resultado: jsonb("resultado").notNull(),
  precoCentavos: bigint("preco_centavos", { mode: "number" }).notNull(),
  areaCentesimos: bigint("area_centesimos", { mode: "number" }).notNull(),
  versao: text("versao").notNull().default("m2-v1"),
  criadoPor: text("criado_por"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [index("servico_orcamentos_owner_idx").on(t.ownerId, t.criadoEm)],
);
export type ServicoGuardado = typeof servicosTable.$inferSelect;
export type ServicoOrcamento = typeof servicoOrcamentosTable.$inferSelect;
