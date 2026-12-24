// ─────────────────────────────────────────────────────────────────────────────
// Os acessos do Master Admin às empresas dos clientes: o banco
// (as regras estão em lib/acessos-plataforma.ts)
// ─────────────────────────────────────────────────────────────────────────────
import { and, desc, eq, gt, gte, lt, sql } from "drizzle-orm";
import { db, acessosPlataformaTable } from "@workspace/db";
import { INTERVALO_DA_VISITA_MIN, juntarArea, lerAreas } from "./acessos-plataforma";

// Duas requisições da mesma visita chegando juntas (o app carrega várias telas
// em paralelo) abririam duas visitas. A trava por empresa, presa à transação,
// põe uma atrás da outra.
const TRAVA_VISITAS = 7344;

export async function anotarVisita(o: { empresaId: number; userId: number; nome: string; area: string; alteracao: boolean; agora?: Date }): Promise<void> {
  const agora = o.agora ?? new Date();
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${TRAVA_VISITAS}, ${o.empresaId})`);
    const [aberta] = await tx.select().from(acessosPlataformaTable)
      .where(and(
        eq(acessosPlataformaTable.empresaId, o.empresaId), eq(acessosPlataformaTable.userId, o.userId),
        gt(acessosPlataformaTable.fim, new Date(agora.getTime() - INTERVALO_DA_VISITA_MIN * 60_000)),
      ))
      .orderBy(desc(acessosPlataformaTable.fim)).limit(1);
    if (aberta) {
      await tx.update(acessosPlataformaTable).set({
        fim: agora,
        leituras: aberta.leituras + (o.alteracao ? 0 : 1),
        alteracoes: aberta.alteracoes + (o.alteracao ? 1 : 0),
        areas: juntarArea(aberta.areas, o.area),
        areasAlteradas: o.alteracao ? juntarArea(aberta.areasAlteradas, o.area) : aberta.areasAlteradas,
      }).where(eq(acessosPlataformaTable.id, aberta.id));
      return;
    }
    await tx.insert(acessosPlataformaTable).values({
      empresaId: o.empresaId, userId: o.userId, nome: o.nome, inicio: agora, fim: agora,
      leituras: o.alteracao ? 0 : 1, alteracoes: o.alteracao ? 1 : 0,
      areas: juntarArea("[]", o.area), areasAlteradas: o.alteracao ? juntarArea("[]", o.area) : "[]",
    });
  });
}

export type VisitaParaTela = {
  id: number; nome: string; inicio: Date; fim: Date; leituras: number; alteracoes: number; areas: string[]; areas_alteradas: string[];
};

export async function visitasDaEmpresa(empresaId: number, o: { limite?: number; desde?: Date; ate?: Date } = {}): Promise<VisitaParaTela[]> {
  const conds = [eq(acessosPlataformaTable.empresaId, empresaId)];
  if (o.desde) conds.push(gte(acessosPlataformaTable.inicio, o.desde));
  if (o.ate) conds.push(lt(acessosPlataformaTable.inicio, o.ate));
  const linhas = await db.select().from(acessosPlataformaTable).where(and(...conds))
    .orderBy(desc(acessosPlataformaTable.inicio)).limit(o.limite ?? 50);
  return linhas.map((l) => ({
    id: l.id, nome: l.nome, inicio: l.inicio, fim: l.fim, leituras: l.leituras, alteracoes: l.alteracoes,
    areas: lerAreas(l.areas), areas_alteradas: lerAreas(l.areasAlteradas),
  }));
}
