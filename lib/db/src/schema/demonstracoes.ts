import { pgTable, serial, text, integer, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// A demonstração sem cadastro (lib/demonstracao.ts): uma linha por visitante
// que abriu a demonstração. A empresa de exemplo dele some quando a
// demonstração vence; esta linha fica — sem dado de pessoa nenhum, só os
// números do funil (quantas abriram, quanto mexeram, quantas viraram cadastro).
// Por isso ela não está no plano de apagar uma empresa (command-center-regras.ts).
// ─────────────────────────────────────────────────────────────────────────────
export const demonstracoesTable = pgTable("demonstracoes", {
  id: serial("id").primaryKey(),
  /** A empresa de exemplo (companies.id) — continua só como número depois de apagada. */
  empresaVisitante: integer("empresa_visitante").notNull(),
  /** O segredo que o navegador guarda: no cadastro, diz de qual demonstração a pessoa veio. */
  chave: text("chave").notNull(),
  criadaEm: timestamp("criada_em", { withTimezone: true }).notNull().defaultNow(),
  expiraEm: timestamp("expira_em", { withTimezone: true }).notNull(),
  apagadaEm: timestamp("apagada_em", { withTimezone: true }),
  /** Pedidos à IA gastos (há um teto por demonstração). */
  iaUsadas: integer("ia_usadas").notNull().default(0),
  /** Quantas alterações o visitante fez: o interesse de verdade. */
  acoes: integer("acoes").notNull().default(0),
  /** Virou cadastro: quando, e a empresa de verdade que nasceu. */
  cadastrouEm: timestamp("cadastrou_em", { withTimezone: true }),
  empresaCadastrada: integer("empresa_cadastrada"),
},
(t) => [
  uniqueIndex("demonstracoes_chave_uq").on(t.chave),
  index("demonstracoes_empresa_idx").on(t.empresaVisitante),
  index("demonstracoes_criada_idx").on(t.criadaEm),
],
);

export type Demonstracao = typeof demonstracoesTable.$inferSelect;

// ─────────────────────────────────────────────────────────────────────────────
// A apresentação ao vivo (melhorias-45): por algumas horas, quem entra por
// joeapp.com.br/apresentacao não esbarra no teto de demonstrações por rede — o
// público inteiro testa junto, no mesmo Wi-Fi. Tem fim marcado e um teto de
// pessoas; os outros tetos (rajada, abertas no total, IA por demonstração) seguem.
// ─────────────────────────────────────────────────────────────────────────────
export const demonstracaoApresentacoesTable = pgTable("demonstracao_apresentacoes", {
  id: serial("id").primaryKey(),
  /** O que o link leva (o navegador manda de volta ao abrir a demonstração). */
  token: text("token").notNull(),
  criadaEm: timestamp("criada_em", { withTimezone: true }).notNull().defaultNow(),
  expiraEm: timestamp("expira_em", { withTimezone: true }).notNull(),
  encerradaEm: timestamp("encerrada_em", { withTimezone: true }),
  /** Quantas pessoas podem entrar por ela e quantas já entraram. */
  maximo: integer("maximo").notNull(),
  usados: integer("usados").notNull().default(0),
  criadaPor: text("criada_por"),
},
(t) => [
  uniqueIndex("demo_apresentacoes_token_uq").on(t.token),
  index("demo_apresentacoes_expira_idx").on(t.expiraEm),
],
);
