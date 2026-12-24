import { pgTable, integer, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// Verificação em duas etapas (lib/dois-fatores.ts)
//
// Numa tabela à parte, e não em `users`, de propósito: várias rotas leem a
// linha inteira do usuário, e o segredo do app autenticador não pode sair por
// descuido numa resposta qualquer. Ninguém lê esta tabela além do login e de
// Meu Perfil → Verificação em duas etapas.
// ─────────────────────────────────────────────────────────────────────────────
export const doisFatoresTable = pgTable("dois_fatores", {
  userId: integer("user_id").primaryKey(),
  /** O segredo em uso (base32). Nulo enquanto a pessoa não confirmou o primeiro código. */
  segredo: text("segredo"),
  /** O segredo do QR, entre o "ativar" e o primeiro código certo. */
  pendente: text("pendente"),
  ativoEm: timestamp("ativo_em", { withTimezone: true }),
  /** Hashes SHA-256 dos códigos de recuperação ainda não usados (JSON). */
  recuperacao: text("recuperacao").notNull().default("[]"),
  /** O último passo de 30 s aceito: um código não vale duas vezes. */
  ultimoPasso: integer("ultimo_passo"),
  /** O desafio do login (hash), entre a senha certa e o código. */
  desafioHash: text("desafio_hash"),
  desafioExpira: timestamp("desafio_expira", { withTimezone: true }),
  desafioTentativas: integer("desafio_tentativas").notNull().default(0),
  /** Códigos errados seguidos; muitos, e a conta espera alguns minutos. */
  falhas: integer("falhas").notNull().default(0),
  bloqueadoAte: timestamp("bloqueado_ate", { withTimezone: true }),
  /** melhorias-94, "Perdi o celular": o hash do link do e-mail que desliga a verificação (30 min, uma vez só). */
  linkHash: text("link_hash"),
  linkExpira: timestamp("link_expira", { withTimezone: true }),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [uniqueIndex("dois_fatores_desafio_idx").on(t.desafioHash), uniqueIndex("dois_fatores_link_idx").on(t.linkHash)],
);

export type DoisFatores = typeof doisFatoresTable.$inferSelect;
