import { pgTable, text, bigint, timestamp, primaryKey } from "drizzle-orm/pg-core";

// ─────────────────────────────────────────────────────────────────────────────
// A voz do JOE de graça (artifacts/api-server/src/lib/voz-cota.ts)
//
// Os caracteres que o JOE mandou o Google falar em cada mês de cobrança do
// Google (o calendário do Pacífico), por voz: chirp (Chirp 3 HD, 1 milhão
// grátis por mês) e wavenet (4 milhões grátis). A conversa na tela usa a melhor
// voz enquanto ela é grátis; acabando, a próxima; acabando as duas, a voz do
// próprio aparelho. Nenhum dado de empresa: só os números do mês.
// ─────────────────────────────────────────────────────────────────────────────
export const vozConsumoTable = pgTable("voz_consumo", {
  mes: text("mes").notNull(), // AAAA-MM, no calendário do Pacífico (o do Google)
  familia: text("familia").notNull(), // chirp | wavenet
  caracteres: bigint("caracteres", { mode: "number" }).notNull().default(0),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
},
(t) => [
  primaryKey({ columns: [t.mes, t.familia] }),
],
);

export type VozConsumo = typeof vozConsumoTable.$inferSelect;
