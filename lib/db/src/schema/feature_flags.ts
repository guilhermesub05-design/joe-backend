import { pgTable, serial, integer, text, boolean, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

// Catálogo de funcionalidades controláveis por conta ("feature flags"). Toda
// funcionalidade nova em teste ganha uma chave aqui (seedada em
// seedFeatureFlags, chamado no boot) com ativoPadrao = false — ela nasce
// desligada pra quem não é admin, e só vira padrão geral quando o admin
// promover ativo_padrao pra true na tela /admin-funcionalidades.html, depois
// de validar em produção com as contas de teste.
export const featureFlagsTable = pgTable("feature_flags", {
  key: text("key").primaryKey(),
  nome: text("nome").notNull(),
  descricao: text("descricao"),
  ativoPadrao: boolean("ativo_padrao").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export type FeatureFlag = typeof featureFlagsTable.$inferSelect;

// Exceção por conta (owner_id) ao padrão geral da flag — true força ligado,
// false força desligado, independente de feature_flags.ativo_padrao.
// Ausência de linha pra (flag_key, owner_id) = a conta segue o padrão geral.
export const featureFlagOverridesTable = pgTable("feature_flag_overrides", {
  id: serial("id").primaryKey(),
  flagKey: text("flag_key").notNull(),
  ownerId: integer("owner_id").notNull(),
  habilitado: boolean("habilitado").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export type FeatureFlagOverride = typeof featureFlagOverridesTable.$inferSelect;

// melhorias-81: a escolha POR EMPRESA (a que o funil lê). A tabela de cima é por USUÁRIO — é a da tela
// /admin-funcionalidades.html e a dos admins semeados —, e o funil lê pela empresa: os dois só batiam quando o id
// do usuário coincidia com o da empresa (o Master Admin). lib/feature-flags.ts resolve: a empresa, depois o
// usuário mais recente dela, depois o padrão geral.
export const featureFlagEmpresasTable = pgTable("feature_flag_empresas", {
  id: serial("id").primaryKey(),
  flagKey: text("flag_key").notNull(),
  empresaId: integer("empresa_id").notNull(),
  habilitado: boolean("habilitado").notNull(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("feature_flag_empresas_uk").on(t.flagKey, t.empresaId)]);
