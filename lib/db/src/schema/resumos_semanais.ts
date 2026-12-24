import { pgTable, serial, integer, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// Resumo semanal por e-mail: o que já saiu (lib/resumo-envio.ts)
//
// Uma linha por pessoa e por semana, gravada ANTES de o e-mail sair: com duas
// ou três instâncias do servidor varrendo ao mesmo tempo, só a que conseguir
// gravar a linha manda — ninguém recebe o mesmo resumo duas vezes. O status
// conta o que aconteceu (enviado, erro, vazio) para quem for conferir. Um envio
// que falhou é tentado de novo, uma hora depois, até três vezes.
// ─────────────────────────────────────────────────────────────────────────────
export const resumosSemanaisTable = pgTable("resumos_semanais", {
  id: serial("id").primaryKey(),
  ownerId: integer("owner_id").notNull(),
  userId: integer("user_id").notNull(),
  /** A segunda-feira (data de Brasília) da semana resumida: "2026-09-28". */
  semana: text("semana").notNull(),
  status: text("status").notNull().default("enviando"),
  erro: text("erro"),
  tentativas: integer("tentativas").notNull().default(1),
  tentativaEm: timestamp("tentativa_em", { withTimezone: true }).notNull().defaultNow(),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  enviadoEm: timestamp("enviado_em", { withTimezone: true }),
},
(t) => [uniqueIndex("resumos_semanais_pessoa_semana_idx").on(t.userId, t.semana)],
);

export type ResumoSemanalEnviado = typeof resumosSemanaisTable.$inferSelect;
