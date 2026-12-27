// ─────────────────────────────────────────────────────────────────────────────
// O Dashboard de quem está começando, e o do vendedor
//
//   GET /primeiros-passos — a gestão: o que falta para a empresa usar o JOE
//                           (Equipe, convites, base, meta, WhatsApp).
//   GET /meu-painel       — o vendedor: os números DELE (o mês, a meta, o
//                           funil, os parados, a posição na Equipe).
//
// As regras moram em lib/painel.ts. Os números da empresa (/analytics)
// continuam da gestão: o vendedor recebia 403 neles e abria um Dashboard de
// zeros, com um erro de JavaScript no meio.
// ─────────────────────────────────────────────────────────────────────────────
import { negocioOperacional } from "../lib/operacional";
import { Router, type IRouter } from "express";
import { and, asc, desc, eq, inArray, sql, isNull } from "drizzle-orm";
import {
  db, usersTable, sellersTable, contactsTable, leadsTable, boardListsTable, leadHistoryTable, settingsTable,
} from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { alcance } from "../lib/alcance";
import { ehGestao } from "../lib/permissoes";
import { planoDoDono } from "../lib/plano";
import { matrizDePlanos } from "../lib/plano-banco";
import { recursoComLicenca, sobMedidaDaEmpresa } from "../lib/licenca-sob-medida";
import { isWppConnected } from "../lib/whatsapp";
import { passosIniciais, painelDoVendedor, ehGanho, noMesDe } from "../lib/painel";
import { carregarMetricas } from "../lib/metricas";

const router: IRouter = Router();

const contar = async (tabela: typeof sellersTable | typeof contactsTable | typeof leadsTable, oid: number) =>
  Number((await db.select({ n: sql<number>`count(*)::int` }).from(tabela).where(eq(tabela.ownerId, oid)))[0]?.n ?? 0);

router.get("/primeiros-passos", async (req, res): Promise<void> => {
  if (!ehGestao(req.user?.role)) { res.status(403).json({ error: "Os primeiros passos da empresa são da gestão." }); return; }
  const oid = ownerId(req);
  // WhatsApp só entra na lista quando o plano DA EMPRESA tem (o Master Admin,
  // visitando, enxerga o que o cliente enxerga). O plano sai junto com as
  // contagens: tudo num vaivém só ao banco.
  const [vendedores, clientes, negocios, pessoas, cfg, plano, matriz, sob] = await Promise.all([
    contar(sellersTable, oid),
    contar(contactsTable, oid),
    contar(leadsTable, oid),
    db.select({ n: sql<number>`count(*)::int` }).from(usersTable).where(eq(usersTable.companyId, oid)).then((r) => Number(r[0]?.n ?? 0)),
    db.select({ metaDefinida: settingsTable.metaDefinida, wppToken: settingsTable.wppToken })
      .from(settingsTable).where(eq(settingsTable.ownerId, oid)).orderBy(desc(settingsTable.id)).limit(1).then((r) => r[0]),
    planoDoDono(oid),
    matrizDePlanos(),
    sobMedidaDaEmpresa(oid),
  ]);
  const temWhatsapp = recursoComLicenca("whatsapp", plano, matriz, sob);
  const passos = passosIniciais({
    vendedores, pessoas, clientes, negocios,
    metaDefinida: cfg?.metaDefinida === true,
    whatsapp: temWhatsapp ? isWppConnected(oid) || !!cfg?.wppToken : null,
  });
  res.json({ passos, feitos: passos.filter((p) => p.feito).length, total: passos.length });
});

router.get("/meu-painel", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const a = alcance(req);
  // O vendedor ligado à Equipe; a gestão, se o login dela também tiver cadastro.
  const sellerId = a.tipo === "meus" ? a.sellerId : (typeof req.sellerId === "number" && req.sellerId > 0 ? req.sellerId : null);
  if (sellerId === null) {
    res.status(a.tipo === "nada" ? 403 : 404).json({ error: a.tipo === "nada" ? a.motivo : "Seu login não está ligado a um cadastro da Equipe." });
    return;
  }
  const [eu] = await db.select({ id: sellersTable.id, name: sellersTable.name, target: sellersTable.target })
    .from(sellersTable).where(and(eq(sellersTable.id, sellerId), eq(sellersTable.ownerId, oid)));
  if (!eu) { res.status(404).json({ error: "Seu cadastro na Equipe não foi encontrado nesta empresa." }); return; }

  const [colunas, negocios, equipe] = await Promise.all([
    db.select({ id: boardListsTable.id, title: boardListsTable.title, color: boardListsTable.color, isWon: boardListsTable.isWon, isLost: boardListsTable.isLost })
      .from(boardListsTable).where(eq(boardListsTable.ownerId, oid)).orderBy(asc(boardListsTable.position), asc(boardListsTable.id)),
    db.select({
      id: leadsTable.id, nome: leadsTable.nome, empresa: leadsTable.empresa, valor: leadsTable.valor, listId: leadsTable.listId,
      estagio: leadsTable.estagio, sellerId: leadsTable.sellerId, closedAt: leadsTable.closedAt, dataCriacao: leadsTable.dataCriacao,
    }).from(leadsTable).where(and(eq(leadsTable.ownerId, oid), negocioOperacional)),
    db.select({ id: sellersTable.id }).from(sellersTable).where(eq(sellersTable.ownerId, oid)),
  ]);

  // A receita do mês de cada um, só para dizer a posição dele — os números
  // dos colegas não saem daqui.
  const agora = new Date();
  // A receita do mês de cada um vem da fonte única (lib/metricas.ts, issue #3):
  // fechado no CRM + vendas avulsas, a mesma conta do Dashboard e do Ranking.
  const metricas = await carregarMetricas(oid, { agora });
  const receitaDoMes = new Map(equipe.map((s) => [s.id, metricas.por_vendedor.find((v) => v.id === s.id)?.receita_mes ?? 0]));

  const meus = negocios.filter((l) => l.sellerId === sellerId);
  const ultimaAtividade = new Map<number, number>();
  if (meus.length) {
    const hist = await db.select({ leadId: leadHistoryTable.leadId, ultima: sql<string>`max(${leadHistoryTable.createdAt})` })
      .from(leadHistoryTable)
      .where(and(eq(leadHistoryTable.ownerId, oid), inArray(leadHistoryTable.leadId, meus.map((l) => l.id))))
      .groupBy(leadHistoryTable.leadId);
    for (const h of hist) ultimaAtividade.set(h.leadId, new Date(h.ultima).getTime());
  }

  res.json(painelDoVendedor({
    sellerId, nome: eu.name, meta: parseFloat(eu.target) || null,
    leads: meus.map((l) => ({
      id: l.id, nome: l.nome, empresa: l.empresa, valor: parseFloat(l.valor) || 0, listId: l.listId, estagio: l.estagio,
      closedAt: l.closedAt ? new Date(l.closedAt as unknown as string) : null, criadoEm: new Date(l.dataCriacao as unknown as string),
    })),
    colunas, ultimaAtividade, receitaDoMesPorVendedor: receitaDoMes, agora,
  }));
});

export default router;
