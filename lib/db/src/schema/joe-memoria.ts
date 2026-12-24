import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

// A memória do JOE (prompt mestre + treinos). O servidor lê e grava por SQL
// (routes/joe-memoria.ts) e cria a tabela no boot (ensure-schema.ts).
//
// Ela está declarada aqui para o drizzle-kit reconhecê-la: tabela que existe no
// banco e não existe no schema, o `pnpm push` oferece APAGAR — e com ela iria a
// personalidade do JOE. As colunas são as mesmas do CREATE TABLE do boot, para
// o push não ter nada a alterar.
export const joeMemoriaTable = pgTable("joe_memoria", {
  id: text("id").primaryKey(),
  conteudo: text("conteudo").notNull(),
  categoria: text("categoria"),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
});

export type JoeMemoria = typeof joeMemoriaTable.$inferSelect;
