import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// Migrações de DADOS que precisam rodar uma vez só
//
// O ensure-schema roda em todo boot, e quase tudo nele é naturalmente
// repetível (CREATE ... IF NOT EXISTS). Uma mudança de dado não é: "todo gestor
// fundador vira diretor" rodado no boot seguinte promoveria também os gestores
// criados depois, de propósito, abaixo do diretor.
//
// Cada migração assim grava o próprio nome aqui NA MESMA instrução em que
// muda os dados. Com a Hostinger subindo duas ou três instâncias ao mesmo
// tempo, só a que conseguir gravar o nome muda alguma coisa.
// ─────────────────────────────────────────────────────────────────────────────

export const migracoesTable = pgTable("migracoes", {
  nome: text("nome").primaryKey(),
  feitaEm: timestamp("feita_em", { withTimezone: true }).notNull().defaultNow(),
  /** O que a migração fez, em uma linha, para quem for conferir depois. */
  detalhes: text("detalhes"),
});

export type Migracao = typeof migracoesTable.$inferSelect;
