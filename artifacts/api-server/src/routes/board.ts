import { Router, type IRouter } from "express";
import { eq, and, asc, sql } from "drizzle-orm";
import { db, boardListsTable, leadsTable, auditLogsTable, type BoardList } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { desfazerAoSairDoGanho } from "../lib/negocio-financeiro";
import { ehGestao } from "../lib/permissoes";

const router: IRouter = Router();

// Listas padrão criadas na primeira vez que o portal abre o Kanban. Baseadas na
// estrutura pedida pelo cliente (estilo Trello). Podem ser renomeadas, recoloridas,
// reordenadas, criadas e removidas livremente depois.
const DEFAULT_LISTS: { title: string; color: string; isWon?: boolean }[] = [
  { title: "COMPROMISSOS", color: "#f97316" },
  { title: "PROSPECT", color: "#00e5ff" },
  { title: "NO SHOW", color: "#ff5470" },
  { title: "FOLLOW-UP", color: "#22d3ee" },
  { title: "REUNIÃO REALIZADA", color: "#a78bfa" },
  { title: "TAREFAS CONCLUÍDAS", color: "#2fe08a", isWon: true },
  { title: "PLANNER DIÁRIO", color: "#fbbf24" },
  { title: "PARCEIROS FUTUROS", color: "#38bdf8" },
];

// Mapeia o estágio legado (enum) para a lista padrão correspondente, usado na
// migração inicial dos leads existentes para o novo modelo de listas e na
// importação de planilha (routes/importacao.ts).
export const ESTAGIO_TO_TITLE: Record<string, string> = {
  prospeccao: "PROSPECT",
  qualificado: "FOLLOW-UP",
  negociacao: "REUNIÃO REALIZADA",
  ganho: "TAREFAS CONCLUÍDAS",
};

function mapList(l: BoardList) {
  return {
    id: l.id,
    owner_id: l.ownerId,
    title: l.title,
    color: l.color,
    position: l.position,
    is_won: l.isWon,
    is_lost: l.isLost,
    created_at: l.createdAt,
  };
}

// Só a gestão (gestor, diretor, Master Admin) altera a estrutura de listas do portal.
function canManage(req: import("express").Request): boolean {
  return ehGestao(req.user?.role);
}

// Garante que o portal tenha listas: na primeira vez cria as padrão e migra os
// leads existentes (por estágio) para a lista correspondente. Idempotente.
// Identificador da trava (pg_advisory_xact_lock) que serializa a criação das
// listas padrão de UMA empresa. Qualquer inteiro serve, desde que fixo.
const TRAVA_LISTAS_PADRAO = 7341;

export async function ensureLists(oid: number): Promise<BoardList[]> {
  const listasDe = (exec: Pick<typeof db, "select">) =>
    exec
      .select()
      .from(boardListsTable)
      .where(eq(boardListsTable.ownerId, oid))
      .orderBy(asc(boardListsTable.position), asc(boardListsTable.id));
  const existing = await listasDe(db);
  if (existing.length) return existing;

  // Empresa nova abrindo o app: o Dashboard e o Kanban pedem as listas ao mesmo
  // tempo, e cada pedido criava as 8 padrão — cinco pedidos juntos davam 40
  // colunas no Kanban (auditoria de outubro/2026). A trava por empresa, presa à
  // transação, faz o segundo pedido esperar o primeiro e encontrar as listas
  // prontas; empresas diferentes não esperam umas pelas outras.
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${TRAVA_LISTAS_PADRAO}, ${oid})`);
    const jaCriadas = await listasDe(tx);
    if (jaCriadas.length) return jaCriadas;

    const created: BoardList[] = [];
    for (let i = 0; i < DEFAULT_LISTS.length; i++) {
      const d = DEFAULT_LISTS[i];
      const [row] = await tx
        .insert(boardListsTable)
        .values({ ownerId: oid, title: d.title, color: d.color, position: i, isWon: !!d.isWon })
        .returning();
      created.push(row);
    }

    const titleToId = new Map(created.map((r) => [r.title, r.id]));
    const fallbackId = created[0]?.id;
    const leads = await tx.select().from(leadsTable).where(eq(leadsTable.ownerId, oid));
    let pos = 0;
    for (const ld of leads) {
      if (ld.listId != null) continue;
      const tid = titleToId.get(ESTAGIO_TO_TITLE[ld.estagio ?? "prospeccao"] ?? "PROSPECT") ?? fallbackId;
      if (tid != null) await tx.update(leadsTable).set({ listId: tid, position: pos++ }).where(eq(leadsTable.id, ld.id));
    }

    return created;
  });
}

router.get("/board/lists", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const lists = await ensureLists(oid);
  res.json(lists.map(mapList));
});

router.post("/board/lists", async (req, res): Promise<void> => {
  if (!canManage(req)) {
    res.status(403).json({ error: "Apenas administradores e gestores podem editar as listas." });
    return;
  }
  const oid = ownerId(req);
  const title = String(req.body?.title ?? "").trim();
  if (!title) {
    res.status(400).json({ error: "Título é obrigatório." });
    return;
  }
  const color = String(req.body?.color ?? "#00e5ff").trim() || "#00e5ff";
  await ensureLists(oid);
  const all = await db.select().from(boardListsTable).where(eq(boardListsTable.ownerId, oid));
  const nextPos = all.reduce((m, l) => Math.max(m, l.position), -1) + 1;
  const [row] = await db
    .insert(boardListsTable)
    .values({ ownerId: oid, title, color, position: nextPos, isWon: false })
    .returning();
  await db.insert(auditLogsTable).values({ ownerId: oid, operador: req.user?.name ?? "Sistema", evento: "LISTA_CRIADA", detalhes: `Lista criada: ${title}` });
  res.status(201).json(mapList(row));
});

router.put("/board/lists/:id", async (req, res): Promise<void> => {
  if (!canManage(req)) {
    res.status(403).json({ error: "Apenas administradores e gestores podem editar as listas." });
    return;
  }
  const oid = ownerId(req);
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "ID inválido" });
    return;
  }
  const updateData: Record<string, unknown> = {};
  if (req.body?.title !== undefined) {
    const t = String(req.body.title).trim();
    if (!t) {
      res.status(400).json({ error: "Título é obrigatório." });
      return;
    }
    updateData.title = t;
  }
  if (req.body?.color !== undefined) updateData.color = String(req.body.color).trim() || "#00e5ff";
  let wonChanged = false;
  if (req.body?.is_won !== undefined) {
    updateData.isWon = !!req.body.is_won;
    wonChanged = true;
    // Ganho e Perdido são mutuamente exclusivos — ligar um desliga o outro,
    // a menos que o próprio request já esteja mexendo em is_lost também.
    if (updateData.isWon && req.body?.is_lost === undefined) updateData.isLost = false;
  }
  if (req.body?.is_lost !== undefined) {
    updateData.isLost = !!req.body.is_lost;
    if (updateData.isLost && req.body?.is_won === undefined) updateData.isWon = false;
  }
  const [row] = await db
    .update(boardListsTable)
    .set(updateData)
    .where(and(eq(boardListsTable.id, id), eq(boardListsTable.ownerId, oid)))
    .returning();
  if (!row) {
    res.status(404).json({ error: "Lista não encontrada" });
    return;
  }
  // Mantém o estágio legado dos leads desta lista coerente com o novo is_won, e
  // grava/limpa closed_at igual ao mover card por card — só marca a data em quem
  // ainda não estava "ganho" (preserva a data de quem já tinha fechado).
  // melhorias-72: numa transação só — os negócios que deixam de ser Ganho levam junto a receita ainda a receber deles.
  if (wonChanged) await db.transaction(async (tx) => {
    if (!row.isWon) {
      const saindo = await tx.select({ id: leadsTable.id }).from(leadsTable)
        .where(and(eq(leadsTable.listId, id), eq(leadsTable.ownerId, oid), eq(leadsTable.estagio, "ganho")));
      if (saindo.length) await desfazerAoSairDoGanho(tx, oid, saindo.map((l) => l.id), req);
    }
    await tx
      .update(leadsTable)
      .set({
        estagio: row.isWon ? "ganho" : "prospeccao",
        closedAt: row.isWon
          ? sql`CASE WHEN ${leadsTable.estagio} <> 'ganho' THEN now() ELSE ${leadsTable.closedAt} END`
          : sql`CASE WHEN ${leadsTable.estagio} = 'ganho' THEN NULL ELSE ${leadsTable.closedAt} END`,
      })
      .where(and(eq(leadsTable.listId, id), eq(leadsTable.ownerId, oid)));
  });
  res.json(mapList(row));
});

router.delete("/board/lists/:id", async (req, res): Promise<void> => {
  if (!canManage(req)) {
    res.status(403).json({ error: "Apenas administradores e gestores podem editar as listas." });
    return;
  }
  const oid = ownerId(req);
  const id = parseInt(String(req.params.id), 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "ID inválido" });
    return;
  }
  const remaining = await db
    .select()
    .from(boardListsTable)
    .where(eq(boardListsTable.ownerId, oid))
    .orderBy(asc(boardListsTable.position), asc(boardListsTable.id));
  if (remaining.length <= 1) {
    res.status(400).json({ error: "O portal precisa ter ao menos uma lista." });
    return;
  }
  // Move os cards desta lista para a primeira lista restante antes de excluir,
  // sincronizando o estágio legado com o is_won da lista de destino.
  const target = remaining.find((l) => l.id !== id);
  // melhorias-72: numa transação só — indo para uma lista que não é Ganho, a receita a receber dos ganhos sai junto.
  if (target) await db.transaction(async (tx) => {
    if (!target.isWon) {
      const saindo = await tx.select({ id: leadsTable.id }).from(leadsTable)
        .where(and(eq(leadsTable.listId, id), eq(leadsTable.ownerId, oid), eq(leadsTable.estagio, "ganho")));
      if (saindo.length) await desfazerAoSairDoGanho(tx, oid, saindo.map((l) => l.id), req);
    }
    await tx
      .update(leadsTable)
      .set({
        listId: target.id,
        estagio: target.isWon ? "ganho" : "prospeccao",
        closedAt: target.isWon
          ? sql`CASE WHEN ${leadsTable.estagio} <> 'ganho' THEN now() ELSE ${leadsTable.closedAt} END`
          : sql`CASE WHEN ${leadsTable.estagio} = 'ganho' THEN NULL ELSE ${leadsTable.closedAt} END`,
      })
      .where(and(eq(leadsTable.listId, id), eq(leadsTable.ownerId, oid)));
  });
  const [row] = await db.delete(boardListsTable).where(and(eq(boardListsTable.id, id), eq(boardListsTable.ownerId, oid))).returning();
  if (!row) {
    res.status(404).json({ error: "Lista não encontrada" });
    return;
  }
  await db.insert(auditLogsTable).values({ ownerId: oid, operador: req.user?.name ?? "Sistema", evento: "LISTA_REMOVIDA", detalhes: `Lista removida: ${row.title}` });
  res.json({ success: true });
});

// Reordena as listas conforme a ordem dos ids recebidos.
router.put("/board/lists-reorder", async (req, res): Promise<void> => {
  if (!canManage(req)) {
    res.status(403).json({ error: "Apenas administradores e gestores podem editar as listas." });
    return;
  }
  const oid = ownerId(req);
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map((n: unknown) => parseInt(String(n), 10)).filter((n: number) => !isNaN(n)) : [];
  for (let i = 0; i < ids.length; i++) {
    await db.update(boardListsTable).set({ position: i }).where(and(eq(boardListsTable.id, ids[i]), eq(boardListsTable.ownerId, oid)));
  }
  const lists = await db.select().from(boardListsTable).where(eq(boardListsTable.ownerId, oid)).orderBy(asc(boardListsTable.position), asc(boardListsTable.id));
  res.json(lists.map(mapList));
});

export default router;
