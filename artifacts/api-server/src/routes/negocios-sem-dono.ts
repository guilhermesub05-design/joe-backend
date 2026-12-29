// Negócios sem dono (issue #5): o que não é de ninguém da Equipe (sem vendedor,
// ou de um vendedor removido) e ainda não foi perdido. A gestão vê a lista e
// atribui; nada é atribuído sozinho, e quem já tem dono não é tirado de ninguém.
import { negocioOperacional } from "../lib/operacional";
import { separarSemDono } from "../lib/metricas-regras";
import { Router, type IRouter } from "express";
import { and, eq, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import { db, leadsTable, sellersTable, boardListsTable, leadHistoryTable, auditLogsTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { soGestao } from "../lib/portas-da-gestao";

const router: IRouter = Router();
const MAX_ITENS = 500, MAX_ATRIBUIR = 2000;

/** A condição "sem dono e não perdido" desta empresa. */
async function condSemDono(oid: number) {
  const [equipe, perdidas] = await Promise.all([
    db.select({ id: sellersTable.id }).from(sellersTable).where(eq(sellersTable.ownerId, oid)),
    db.select({ id: boardListsTable.id }).from(boardListsTable).where(and(eq(boardListsTable.ownerId, oid), eq(boardListsTable.isLost, true))),
  ]);
  const ids = equipe.map((s) => s.id), perdas = perdidas.map((l) => l.id);
  return and(
    eq(leadsTable.ownerId, oid),
    negocioOperacional, // #4: o Histórico não pede dono
    ids.length ? or(isNull(leadsTable.sellerId), notInArray(leadsTable.sellerId, ids)) : sql`true`,
    perdas.length ? or(isNull(leadsTable.listId), notInArray(leadsTable.listId, perdas)) : sql`true`,
  );
}

router.get("/leads/sem-dono", soGestao, async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const cond = await condSemDono(oid);
  const [[tot], itens, colunas, vendedores, todos] = await Promise.all([
    db.select({ n: sql<number>`count(*)::int`, valor: sql<string>`coalesce(sum(${leadsTable.valor}), 0)` }).from(leadsTable).where(cond),
    db.select({ id: leadsTable.id, nome: leadsTable.nome, empresa: leadsTable.empresa, valor: leadsTable.valor, listId: leadsTable.listId, criado: leadsTable.dataCriacao })
      .from(leadsTable).where(cond).orderBy(sql`${leadsTable.valor} desc`, leadsTable.id).limit(MAX_ITENS),
    db.select({ id: boardListsTable.id, title: boardListsTable.title }).from(boardListsTable).where(eq(boardListsTable.ownerId, oid)),
    db.select({ id: sellersTable.id, nome: sellersTable.name }).from(sellersTable).where(eq(sellersTable.ownerId, oid)).orderBy(sellersTable.name),
    db.select({ sellerId: leadsTable.sellerId, listId: leadsTable.listId, estagio: leadsTable.estagio }).from(leadsTable).where(cond),
  ]);
  const titulo = new Map(colunas.map((c) => [c.id, c.title]));
  // Issue #33: a mesma separação do Ranking (abertos, ganhos, sem etapa), para os dois números baterem.
  const [ganhas, perdidas] = await Promise.all([
    db.select({ id: boardListsTable.id }).from(boardListsTable).where(and(eq(boardListsTable.ownerId, oid), eq(boardListsTable.isWon, true))),
    db.select({ id: boardListsTable.id }).from(boardListsTable).where(and(eq(boardListsTable.ownerId, oid), eq(boardListsTable.isLost, true))),
  ]);
  const partes = separarSemDono(todos.map((l) => ({ ...l, sellerId: null })), new Set(), new Set(ganhas.map((x) => x.id)), new Set(perdidas.map((x) => x.id)));
  res.json({
    n: tot?.n ?? 0,
    abertos: partes.abertos, ganhos: partes.ganhos, sem_etapa: partes.sem_etapa,
    valor: Math.round((Number(tot?.valor) || 0) * 100) / 100,
    itens: itens.map((l) => ({ id: l.id, nome: l.nome, empresa: l.empresa, valor: Number(l.valor) || 0, lista: l.listId != null ? titulo.get(l.listId) ?? "" : "", criado_em: l.criado })),
    mostrando: itens.length,
    vendedores,
  });
});

router.post("/leads/atribuir", soGestao, async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const sellerId = Number(req.body?.seller_id);
  const todos = req.body?.todos === true;
  const pedidos: unknown[] = Array.isArray(req.body?.lead_ids) ? req.body.lead_ids : [];
  const ids = [...new Set(pedidos.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))];
  if (!Number.isSafeInteger(sellerId) || sellerId <= 0) { res.status(400).json({ error: "Escolha o vendedor." }); return; }
  if (!todos && !ids.length) { res.status(400).json({ error: "Escolha ao menos um negócio." }); return; }
  if (ids.length > MAX_ATRIBUIR) { res.status(400).json({ error: `No máximo ${MAX_ATRIBUIR} negócios por vez.` }); return; }
  const [vendedor] = await db.select({ id: sellersTable.id, nome: sellersTable.name }).from(sellersTable)
    .where(and(eq(sellersTable.id, sellerId), eq(sellersTable.ownerId, oid)));
  if (!vendedor) { res.status(404).json({ error: "Esse vendedor não está na Equipe desta empresa." }); return; }

  // Só os que continuam sem dono: quem já tem dono não é tirado de ninguém.
  const cond = await condSemDono(oid);
  const operador = req.user?.name ?? "Gestão";
  const feitos = await db.transaction(async (tx) => {
    const alvo = await tx.select({ id: leadsTable.id }).from(leadsTable)
      .where(todos ? cond : and(cond, inArray(leadsTable.id, ids))).limit(MAX_ATRIBUIR);
    if (!alvo.length) return [];
    const alvoIds = alvo.map((l) => l.id);
    await tx.update(leadsTable).set({ sellerId }).where(and(eq(leadsTable.ownerId, oid), inArray(leadsTable.id, alvoIds)));
    await tx.insert(leadHistoryTable).values(alvoIds.map((leadId) => ({
      ownerId: oid, leadId, tipo: "nota", titulo: "Dono atribuído", descricao: `Negócio sem dono atribuído a ${vendedor.nome}.`, operador,
    })));
    await tx.insert(auditLogsTable).values({
      ownerId: oid, operador, evento: "NEGOCIOS_ATRIBUIDOS",
      detalhes: `${alvoIds.length} negócio(s) sem dono atribuído(s) a ${vendedor.nome} (ID ${vendedor.id}).`,
    });
    return alvoIds;
  });
  res.json({ atribuidos: feitos.length, vendedor: vendedor.nome });
});

export default router;
