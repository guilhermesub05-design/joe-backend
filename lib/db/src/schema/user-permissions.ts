import { pgTable, serial, integer, text, boolean, timestamp, index, unique } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// O que cada vendedor pode abrir
//
// Quem edita isto é o GESTOR da empresa, sobre o time dele. É diferente de
// `feature_flags`, e a diferença importa:
//
//   feature_flags        — "esta funcionalidade já está liberada para esta
//                           conta?"  Controle do dono da plataforma, usado para
//                           lançar coisa nova aos poucos.
//
//   user_permissions     — "este vendedor pode abrir este módulo?"  Controle do
//   (esta tabela)          cliente sobre a própria equipe.
//
// São duas perguntas que por acaso têm a mesma cara. Se fossem a mesma tabela,
// o gestor ligaria um módulo que ainda não foi liberado para a conta dele, ou o
// lançamento de uma funcionalidade nova religaria o que ele desligou de
// propósito para um vendedor. Separadas, a regra fica simples: o módulo aparece
// quando a conta TEM a funcionalidade E o vendedor TEM a permissão.
//
// AUSÊNCIA DE LINHA É O PADRÃO DO PAPEL, NÃO "PROIBIDO"
//
// Uma linha aqui é uma EXCEÇÃO ao padrão do papel. Sem isso, todo vendedor novo
// nasceria sem acesso a nada até alguém clicar em quinze chaves — e o gestor
// concluiria, com razão, que o sistema veio quebrado.
// ─────────────────────────────────────────────────────────────────────────────

export const userPermissionsTable = pgTable("user_permissions", {
  id: serial("id").primaryKey(),
  /** De quem é a permissão. */
  userId: integer("user_id").notNull(),
  /** Guardado junto para a consulta nunca precisar sair da empresa. */
  companyId: integer("company_id").notNull(),
  /** A chave do módulo (ver MODULOS em lib/permissoes.ts). */
  modulo: text("modulo").notNull(),
  /** true força liberado, false força bloqueado. */
  permitido: boolean("permitido").notNull(),
  /** Quem mexeu por último — o gestor. Para o cliente auditar o próprio time. */
  updatedBy: integer("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
},
(t) => [
  index("user_permissions_user_idx").on(t.userId),
  // Sem o par único, ligar e desligar a mesma chave iria empilhando linhas, e a
  // resposta passaria a depender de qual delas a consulta encontrasse primeiro:
  // a mesma tela mostrando coisas diferentes a cada recarga.
  unique("user_permissions_par_uk").on(t.userId, t.modulo),
],
);

export type UserPermission = typeof userPermissionsTable.$inferSelect;
