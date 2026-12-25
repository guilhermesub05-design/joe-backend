import { pgTable, serial, integer, text, numeric, jsonb, timestamp, index } from "drizzle-orm/pg-core";

// O orçamento por peso de um cliente (melhorias-52): o peso que ele pediu e o preço que
// saiu da conta, com a foto da conta (o produto pode mudar depois; o orçamento não).
export const produtoOrcamentosTable = pgTable("produto_orcamentos", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  productId: integer("product_id"),
  produtoNome: text("produto_nome").notNull(),
  cliente: text("cliente").notNull(),
  gramas: integer("gramas").notNull(),
  embalagem: numeric("embalagem", { precision: 15, scale: 2 }).notNull().default("0"),
  custo: numeric("custo", { precision: 15, scale: 2 }).notNull(),
  preco: numeric("preco", { precision: 15, scale: 2 }).notNull(),
  detalhe: jsonb("detalhe"),
  criadoPor: text("criado_por"),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("produto_orcamentos_owner_idx").on(t.ownerId, t.criadoEm)]);

export type ProdutoOrcamento = typeof produtoOrcamentosTable.$inferSelect;
