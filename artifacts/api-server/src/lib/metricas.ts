// A fonte única de receita, meta e MRR (issue #3): lê o banco uma vez e passa
// para a conta pura (metricas-regras.ts). Dashboard, Equipe, Ranking, painel
// do vendedor, JOE AI e resumo semanal chamam daqui.
import { negocioOperacional, vendedorOperacional } from "./operacional";
import { and, desc, eq, gte, lt, isNull } from "drizzle-orm";
import { db, leadsTable, boardListsTable, salesTable, sellersTable, settingsTable } from "@workspace/db";
import { metricasDoMes, referenciaDoMes, type Metricas } from "./metricas-regras";

export async function carregarMetricas(
  oid: number,
  o: { mes?: { ano: number; mes0: number } | null; sellerId?: number | null; agora?: Date; ate?: Date } = {},
): Promise<Metricas> {
  const ref = referenciaDoMes(o.agora ?? new Date(), o.mes ?? null);
  return (await carregarMetricasDosMeses(oid, [ref], o))[0]!;
}

/** Os últimos `n` meses (do mais antigo ao atual), numa leitura só: a Evolução da receita. */
export async function serieDaReceita(oid: number, n: number, agora = new Date()): Promise<Metricas[]> {
  const refs = Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth() - (n - 1 - i), 1));
    return referenciaDoMes(agora, { ano: d.getUTCFullYear(), mes0: d.getUTCMonth() });
  });
  return carregarMetricasDosMeses(oid, refs, {});
}

async function carregarMetricasDosMeses(oid: number, refs: Date[], o: { sellerId?: number | null; ate?: Date }): Promise<Metricas[]> {
  const inicio = new Date(Math.min(...refs.map((r) => Date.UTC(r.getUTCFullYear(), r.getUTCMonth(), 1))));
  const fim = new Date(Math.max(...refs.map((r) => Date.UTC(r.getUTCFullYear(), r.getUTCMonth() + 1, 1))));
  const [leads, colunas, vendas, vendedores, [cfg]] = await Promise.all([
    db.select({
      id: leadsTable.id, nome: leadsTable.nome, empresa: leadsTable.empresa, valor: leadsTable.valor, sellerId: leadsTable.sellerId,
      listId: leadsTable.listId, estagio: leadsTable.estagio, closedAt: leadsTable.closedAt,
    }).from(leadsTable).where(and(eq(leadsTable.ownerId, oid), negocioOperacional)), // #4: o Histórico fica fora
    db.select({ id: boardListsTable.id, position: boardListsTable.position, isWon: boardListsTable.isWon, isLost: boardListsTable.isLost })
      .from(boardListsTable).where(eq(boardListsTable.ownerId, oid)),
    db.select({ id: salesTable.id, sellerId: salesTable.sellerId, produto: salesTable.productName, valor: salesTable.value, criadaEm: salesTable.createdAt })
      .from(salesTable).where(and(eq(salesTable.ownerId, oid), gte(salesTable.createdAt, inicio), lt(salesTable.createdAt, fim))),
    db.select({ id: sellersTable.id, nome: sellersTable.name, cota: sellersTable.target }).from(sellersTable).where(and(eq(sellersTable.ownerId, oid), vendedorOperacional)), // #11: sem os vendedores de exemplo
    db.select({ meta: settingsTable.metaMensal, definida: settingsTable.metaDefinida, mrr: settingsTable.mrr, atualizado: settingsTable.updatedAt })
      .from(settingsTable).where(eq(settingsTable.ownerId, oid)).orderBy(desc(settingsTable.id)).limit(1),
  ]);
  const num = (v: unknown) => Number(v ?? 0) || 0;
  const data = (v: unknown) => (v == null ? null : new Date(v as string));
  const mrr = num(cfg?.mrr);
  const dados = {
    negocios: leads.map((l) => ({ ...l, valor: num(l.valor), closedAt: data(l.closedAt) })),
    colunas,
    vendas: vendas.map((v) => ({ ...v, valor: num(v.valor), criadaEm: data(v.criadaEm)! })),
    vendedores: vendedores.map((v) => ({ id: v.id, nome: v.nome, cota: num(v.cota) || null })),
    metaDaEmpresa: cfg?.definida ? num(cfg.meta) || null : null,
    mrr: mrr > 0 ? { valor: mrr, informadoEm: data(cfg?.atualizado) } : null,
    sellerId: o.sellerId ?? null,
  };
  return refs.map((agora) => metricasDoMes({ ...dados, agora, ate: o.ate }));
}
