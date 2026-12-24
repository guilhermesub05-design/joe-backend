// A contagem das perguntas ao Agente com a IA da plataforma (ia_uso_empresa),
// por empresa e mês de Brasília. Contar nunca derruba a resposta.
import { and, eq, sql } from "drizzle-orm";
import { db, iaUsoEmpresaTable } from "@workspace/db";
import { mesBr } from "./command-center-regras";
import { planoDoDono } from "./plano";
import { vereditoDeIa, type VereditoDeIa } from "./ia-limite-regras";

export async function usoDeIaNoMes(ownerId: number, mes = mesBr(Date.now())): Promise<number> {
  const [linha] = await db.select({ n: iaUsoEmpresaTable.perguntas }).from(iaUsoEmpresaTable)
    .where(and(eq(iaUsoEmpresaTable.mes, mes), eq(iaUsoEmpresaTable.ownerId, ownerId)));
  return Number(linha?.n ?? 0);
}

export async function vereditoDaEmpresa(ownerId: number): Promise<VereditoDeIa> {
  const [plano, usado] = await Promise.all([planoDoDono(ownerId), usoDeIaNoMes(ownerId)]);
  return vereditoDeIa(plano, usado);
}

export async function contarPerguntaDeIa(ownerId: number, mes = mesBr(Date.now())): Promise<void> {
  await db.insert(iaUsoEmpresaTable).values({ mes, ownerId, perguntas: 1, atualizadoEm: new Date() })
    .onConflictDoUpdate({
      target: [iaUsoEmpresaTable.mes, iaUsoEmpresaTable.ownerId],
      set: { perguntas: sql`${iaUsoEmpresaTable.perguntas} + 1`, atualizadoEm: new Date() },
    });
}
