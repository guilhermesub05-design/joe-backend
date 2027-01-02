import { pgTable, serial, text, numeric, integer, boolean, timestamp, jsonb } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const productsTable = pgTable("products", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id"),
  name: text("name").notNull(),
  category: text("category"),
  price: numeric("price", { precision: 15, scale: 2 }).notNull().default("0"),
  commissionRate: numeric("commission_rate", { precision: 5, scale: 2 }).notNull().default("0"),
  active: boolean("active").notNull().default(true),
  // A precificação (lib/precificacao-regras.ts). Vazio = ainda não precificado
  // (custo) ou "usa o padrão da empresa" (os percentuais, settings.precificacaoPadrao).
  // A comissão da venda é a commissionRate acima — uma só, a do fechamento.
  custoAquisicao: numeric("custo_aquisicao", { precision: 15, scale: 2 }),
  freteEntrada: numeric("frete_entrada", { precision: 15, scale: 2 }),
  dvImpostos: numeric("dv_impostos", { precision: 5, scale: 2 }),
  // Cada imposto sobre a venda, em pontos-base ({ "icms": 1800, "pis": 65 }); dv_impostos guarda a soma.
  impostos: jsonb("impostos"),
  // As taxas da adquirente por forma de pagamento ({ credito, debito, pix }, pontos-base) e a forma que entra no preço.
  taxas: jsonb("taxas"),
  formaPagamento: text("forma_pagamento"),
  dvTaxas: numeric("dv_taxas", { precision: 5, scale: 2 }),
  dvFreteSaida: numeric("dv_frete_saida", { precision: 5, scale: 2 }),
  dfPercentual: numeric("df_percentual", { precision: 5, scale: 2 }),
  margemAlvo: numeric("margem_alvo", { precision: 5, scale: 2 }),
  precificadoEm: timestamp("precificado_em", { withTimezone: true }),
  // A precificação por peso (melhorias-52, lib/peso-regras.ts): "un" ou "kg"; a ficha técnica
  // (insumos, rendimento, perda) e as porções (gramas, embalagem). No "kg", o custo de aquisição é o custo por kg.
  unidade: text("unidade").notNull().default("un"),
  ficha: jsonb("ficha"),
  porcoes: jsonb("porcoes"),
  // Estoque e código de barras (melhorias-153): o código (EAN/UPC/Code-128), o SKU, se controla estoque, o saldo,
  // o mínimo para o alerta, se aceita ficar negativo, a unidade do estoque e a praça de impressão (restaurante).
  codigoBarras: text("codigo_barras"),
  sku: text("sku"),
  controlaEstoque: boolean("controla_estoque").notNull().default(false),
  estoque: numeric("estoque", { precision: 15, scale: 3 }).notNull().default("0"),
  estoqueMinimo: numeric("estoque_minimo", { precision: 15, scale: 3 }),
  permiteNegativo: boolean("permite_negativo").notNull().default(false),
  unidadeEstoque: text("unidade_estoque").notNull().default("UN"),
  praca: text("praca"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertProductSchema = createInsertSchema(productsTable).omit({ id: true, createdAt: true });
export type InsertProduct = z.infer<typeof insertProductSchema>;
export type Product = typeof productsTable.$inferSelect;
