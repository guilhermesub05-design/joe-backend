import { pgTable, serial, integer, text, boolean, timestamp, unique } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// O perfil de cada papel, por empresa
//
// É a tela Perfis de acesso: o diretor liga e desliga módulos para "todos os
// vendedores" e "todos os gestores" da empresa dele. Uma linha aqui é uma
// escolha da empresa sobre um módulo, para um papel.
//
// Três níveis decidem o que uma pessoa abre (ver lib/permissoes.ts):
//
//   o teto do papel  →  a exceção da pessoa (user_permissions)  →  este perfil
//
// AUSÊNCIA DE LINHA É O PADRÃO DO JOE, NÃO "PROIBIDO"
//
// Guardar só o que a empresa escolheu — e não uma cópia do catálogo inteiro —
// é o que faz um módulo novo chegar ligado ou desligado conforme o padrão dele,
// sem ninguém precisar rodar migração para cada cliente. "Voltar ao padrão do
// JOE" é apagar as linhas daquele papel.
// ─────────────────────────────────────────────────────────────────────────────

export const perfisDeAcessoTable = pgTable("perfis_de_acesso", {
  id: serial("id").primaryKey(),
  /** A empresa dona do perfil. */
  companyId: integer("company_id").notNull(),
  /** "vendedor" ou "gestor" — diretor e Master Admin não têm perfil: abrem tudo. */
  papel: text("papel").notNull(),
  /** A chave do módulo (ver MODULOS em lib/permissoes.ts). */
  modulo: text("modulo").notNull(),
  /** true liga para todos daquele papel, false desliga. */
  permitido: boolean("permitido").notNull(),
  /** Quem mexeu por último. */
  updatedBy: integer("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
},
(t) => [
  // Uma escolha por módulo, por papel, por empresa. Sem o trio único, ligar e
  // desligar a mesma chave iria empilhando linhas, e a resposta dependeria de
  // qual delas a consulta encontrasse primeiro.
  unique("perfis_de_acesso_uk").on(t.companyId, t.papel, t.modulo),
],
);

export type PerfilDeAcesso = typeof perfisDeAcessoTable.$inferSelect;
