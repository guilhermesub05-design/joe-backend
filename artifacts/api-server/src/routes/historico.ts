// ───────────────────────────────────────────────────────────────────────────
// Issue #4 (B2): o Histórico — os negócios arquivados, fora das métricas
// operacionais e consultáveis. A gestão arquiva e desarquiva um negócio, um
// lote de importação inteiro ou os de antes de uma data; tudo auditado, nada
// apagado. O Command Center vê e desfaz a correção B2 dos dados antigos.
//
//   GET  /historico                       o total, os lotes com arquivados e os negócios (até 300)
//   POST /historico/arquivar               { ids } | { importacao_id } | { antes_de: "AAAA-MM-DD" }
//   POST /historico/desarquivar            { ids } | { importacao_id } | { motivo }
//   GET  /admin/historico-b2               (Command Center) o que a correção B2 fez
//   POST /admin/historico-b2/desfazer      (Command Center) desfaz a correção B2
// ───────────────────────────────────────────────────────────────────────────
import { Router, type IRouter, type Request } from "express";
import { and, desc, eq, inArray, isNotNull, isNull, lt, notInArray, or, sql, type SQL } from "drizzle-orm";
import { db, leadsTable, boardListsTable, importacoesTable, auditLogsTable } from "@workspace/db";
import { ownerId, exigePlataforma } from "../lib/tenant";
import { soGestao } from "../lib/portas-da-gestao";
import { lerAjuste } from "../lib/ajustes-plataforma";
import { MOTIVO, TEXTO_DO_MOTIVO, lerDataDeCorte } from "../lib/historico-regras";
import { MARCA_B2, desfazerHistoricoB2, type MarcaB2 } from "../lib/historico-b2";

const router: IRouter = Router();
const MAX_ITENS = 300, MAX_IDS = 2000;

const idsDoPedido = (v: unknown): number[] | null => {
  if (!Array.isArray(v) || !v.length || v.length > MAX_IDS) return null;
  const ids = v.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  return ids.length === v.length ? ids : null;
};
const quem = (req: Request) => req.user?.name ?? "Gestão";

/** Aberto: nem na coluna de ganhos, nem na de perdidos (sem coluna, pelo estágio). Lote e data só arquivam o aberto. */
async function condAberto(oid: number): Promise<SQL> {
  const fechadas = await db.select({ id: boardListsTable.id }).from(boardListsTable)
    .where(and(eq(boardListsTable.ownerId, oid), or(eq(boardListsTable.isWon, true), eq(boardListsTable.isLost, true))));
  const ids = fechadas.map((c) => c.id);
  return and(
    isNull(leadsTable.closedAt),
    or(and(isNull(leadsTable.listId), sql`${leadsTable.estagio} <> 'ganho'`), ids.length ? notInArray(leadsTable.listId, ids) : isNotNull(leadsTable.listId)),
  )!;
}

router.get("/historico", soGestao, async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const arq = and(eq(leadsTable.ownerId, oid), isNotNull(leadsTable.arquivadoEm));
  const [[tot], lotes, itens] = await Promise.all([
    db.select({ n: sql<number>`count(*)::int`, valor: sql<string>`coalesce(sum(${leadsTable.valor}), 0)` }).from(leadsTable).where(arq),
    db.select({
      importacao_id: leadsTable.importacaoId, n: sql<number>`count(*)::int`,
      fonte: importacoesTable.fonte, arquivo: importacoesTable.arquivoNome, em: importacoesTable.concluidaEm, quem: importacoesTable.criadoPorNome,
    }).from(leadsTable).leftJoin(importacoesTable, and(eq(importacoesTable.id, leadsTable.importacaoId), eq(importacoesTable.ownerId, oid)))
      .where(arq).groupBy(leadsTable.importacaoId, importacoesTable.fonte, importacoesTable.arquivoNome, importacoesTable.concluidaEm, importacoesTable.criadoPorNome)
      .orderBy(desc(sql`count(*)`)),
    db.select({
      id: leadsTable.id, nome: leadsTable.nome, empresa: leadsTable.empresa, valor: leadsTable.valor, data_criacao: leadsTable.dataCriacao,
      arquivado_em: leadsTable.arquivadoEm, motivo: leadsTable.arquivadoMotivo, importacao_id: leadsTable.importacaoId,
    }).from(leadsTable).where(arq).orderBy(desc(leadsTable.arquivadoEm), desc(leadsTable.valor)).limit(MAX_ITENS),
  ]);
  res.json({
    n: tot?.n ?? 0, valor: Number(tot?.valor ?? 0),
    lotes: lotes.map((l) => ({ ...l, fonte: l.importacao_id == null ? null : l.fonte ?? "importacao" })),
    itens: itens.map((i) => ({ ...i, valor: Number(i.valor), motivo_texto: TEXTO_DO_MOTIVO[i.motivo ?? ""] ?? "Arquivado" })),
    limite: MAX_ITENS,
  });
});

router.post("/historico/arquivar", soGestao, async (req, res): Promise<void> => {
  const oid = ownerId(req), b = req.body ?? {}, agora = new Date();
  const ids = b.ids !== undefined ? idsDoPedido(b.ids) : null;
  const lote = b.importacao_id !== undefined ? Number(b.importacao_id) : null;
  const antes = b.antes_de !== undefined ? lerDataDeCorte(b.antes_de, agora) : null;
  let alvo: SQL | undefined, como: string;
  if (ids) { alvo = inArray(leadsTable.id, ids); como = `${ids.length} negócio(s) escolhido(s)`; }
  else if (lote && Number.isInteger(lote) && lote > 0) { alvo = and(eq(leadsTable.importacaoId, lote), await condAberto(oid)); como = `os abertos do lote #${lote}`; }
  else if (antes) { alvo = and(lt(leadsTable.dataCriacao, antes), await condAberto(oid)); como = `os abertos criados antes de ${antes.toISOString().slice(0, 10).split("-").reverse().join("/")}`; }
  else { res.status(400).json({ error: "Diga o que arquivar: os negócios (ids), um lote de importação ou uma data (AAAA-MM-DD, não no futuro)." }); return; }
  const feitos = await db.transaction(async (tx) => {
    const r = await tx.update(leadsTable).set({ arquivadoEm: agora, arquivadoMotivo: MOTIVO.manual })
      .where(and(eq(leadsTable.ownerId, oid), isNull(leadsTable.arquivadoEm), alvo)).returning({ id: leadsTable.id });
    if (r.length) await tx.insert(auditLogsTable).values({ ownerId: oid, operador: quem(req), evento: "HISTORICO_ARQUIVADO", detalhes: `${r.length} negócio(s) foram para o Histórico (${como}). Nada foi apagado.` });
    return r.length;
  });
  res.json({ arquivados: feitos });
});

// Issue #11 (B9): "Arquivar todos" — o caminho reversível de limpar o funil (a gestão). Volta com "Desarquivar".
router.post("/historico/arquivar-todos", soGestao, async (req, res): Promise<void> => {
  const oid = ownerId(req), agora = new Date();
  const feitos = await db.transaction(async (tx) => {
    const r = await tx.update(leadsTable).set({ arquivadoEm: agora, arquivadoMotivo: MOTIVO.todos })
      .where(and(eq(leadsTable.ownerId, oid), isNull(leadsTable.arquivadoEm))).returning({ id: leadsTable.id });
    if (r.length) await tx.insert(auditLogsTable).values({ ownerId: oid, operador: quem(req), evento: "HISTORICO_ARQUIVADO", detalhes: `${r.length} negócio(s) foram para o Histórico ("Arquivar todos"). Nada foi apagado: Kanban › Histórico › Desarquivar.` });
    return r.length;
  });
  res.json({ arquivados: feitos });
});

router.post("/historico/desarquivar", soGestao, async (req, res): Promise<void> => {
  const oid = ownerId(req), b = req.body ?? {};
  const ids = b.ids !== undefined ? idsDoPedido(b.ids) : null;
  const lote = b.importacao_id !== undefined ? Number(b.importacao_id) : null;
  const motivo = typeof b.motivo === "string" && Object.values(MOTIVO).includes(b.motivo) ? b.motivo : null;
  let alvo: SQL | undefined, como: string;
  if (ids) { alvo = inArray(leadsTable.id, ids); como = `${ids.length} negócio(s) escolhido(s)`; }
  else if (lote && Number.isInteger(lote) && lote > 0) { alvo = eq(leadsTable.importacaoId, lote); como = `o lote #${lote}`; }
  else if (motivo) { alvo = eq(leadsTable.arquivadoMotivo, motivo); como = TEXTO_DO_MOTIVO[motivo] ?? motivo; }
  else { res.status(400).json({ error: "Diga o que desarquivar: os negócios (ids), um lote de importação ou o motivo." }); return; }
  const feitos = await db.transaction(async (tx) => {
    const r = await tx.update(leadsTable).set({ arquivadoEm: null, arquivadoMotivo: null })
      .where(and(eq(leadsTable.ownerId, oid), isNotNull(leadsTable.arquivadoEm), alvo)).returning({ id: leadsTable.id });
    if (r.length) await tx.insert(auditLogsTable).values({ ownerId: oid, operador: quem(req), evento: "HISTORICO_DESARQUIVADO", detalhes: `${r.length} negócio(s) voltaram ao funil (${como}).` });
    return r.length;
  });
  res.json({ desarquivados: feitos });
});

// ── Command Center: a correção B2 dos dados já importados ──────────────────
router.get("/admin/historico-b2", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const m = await lerAjuste<MarcaB2>(MARCA_B2);
  const [ainda] = await db.select({ n: sql<number>`count(*)::int` }).from(leadsTable).where(eq(leadsTable.arquivadoMotivo, MOTIVO.boot));
  res.json({ feita: !!m, ...(m ?? {}), ainda_arquivados: ainda?.n ?? 0 });
});

router.post("/admin/historico-b2/desfazer", async (req, res): Promise<void> => {
  if (!exigePlataforma(req, res)) return;
  const n = await desfazerHistoricoB2(req.user?.name ?? "Master Admin");
  res.json({ desarquivados: n });
});

export default router;
