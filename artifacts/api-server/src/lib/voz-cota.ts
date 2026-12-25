// ─────────────────────────────────────────────────────────────────────────────
// A contagem da voz de graça no banco (voz_consumo): quanto o JOE já mandou o
// Google falar no mês, por voz. O joe_voice.ts decide com isso qual voz usar
// (a melhor que ainda é grátis); somar nunca derruba a fala.
// ─────────────────────────────────────────────────────────────────────────────
import { and, eq, sql } from "drizzle-orm";
import { db, vozConsumoTable } from "@workspace/db";
import type { CotaDaVoz } from "./joe_voice";

export const cotaDoBanco: CotaDaVoz = {
  async usado(familia, mes) {
    const [linha] = await db.select({ caracteres: vozConsumoTable.caracteres }).from(vozConsumoTable)
      .where(and(eq(vozConsumoTable.mes, mes), eq(vozConsumoTable.familia, familia)));
    return Number(linha?.caracteres ?? 0);
  },
  async somar(familia, mes, caracteres) {
    await db.insert(vozConsumoTable).values({ mes, familia, caracteres, atualizadoEm: new Date() })
      .onConflictDoUpdate({
        target: [vozConsumoTable.mes, vozConsumoTable.familia],
        set: { caracteres: sql`${vozConsumoTable.caracteres} + ${caracteres}`, atualizadoEm: new Date() },
      });
  },
};
