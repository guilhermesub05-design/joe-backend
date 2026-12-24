import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// Marcas da plataforma: fatos pequenos que o próprio servidor anota no banco
//
// Hoje, uma só: "este banco atende o domínio público X" (lib/ambiente.ts). É
// ela que permite a um JOE rodando no computador de alguém perceber que está
// ligado ao banco de PRODUÇÃO — e avisar, em vermelho, antes de um teste virar
// dado de cliente de verdade.
// ─────────────────────────────────────────────────────────────────────────────
export const plataformaMarcasTable = pgTable("plataforma_marcas", {
  chave: text("chave").primaryKey(),
  valor: text("valor").notNull(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
});

export type PlataformaMarca = typeof plataformaMarcasTable.$inferSelect;
