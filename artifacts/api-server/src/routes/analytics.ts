import { Router, type IRouter } from "express";
import { eq, and, asc, desc } from "drizzle-orm";
import { db, leadsTable, sellersTable, settingsTable, boardListsTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";

const router: IRouter = Router();

const META_ALVO_DEFAULT = 100000;

router.get("/analytics", async (req, res): Promise<void> => {
  const oid = ownerId(req);

  const leads = await db.select().from(leadsTable).where(eq(leadsTable.ownerId, oid));
  // "Ganho" = card em uma lista marcada como is_won. Fallback para o estágio
  // legado quando o portal ainda não tem listas criadas.
  const wonLists = await db.select({ id: boardListsTable.id }).from(boardListsTable).where(and(eq(boardListsTable.ownerId, oid), eq(boardListsTable.isWon, true)));
  const wonSet = new Set(wonLists.map((l) => l.id));

  const totalLeads = leads.length;
  const leadsGanhos = leads.filter((l) => (wonSet.size > 0 ? l.listId != null && wonSet.has(l.listId) : l.estagio === "ganho"));
  const receitaLeads = leadsGanhos.reduce((acc, l) => acc + parseFloat(l.valor), 0);

  const sellers = await db.select().from(sellersTable).where(eq(sellersTable.ownerId, oid));
  const receitaEquipe = sellers.reduce((acc, s) => acc + parseFloat(s.revenue), 0);

  const receitaTotal = receitaLeads + receitaEquipe;
  const ticketMedio = leadsGanhos.length > 0 ? receitaLeads / leadsGanhos.length : 0;
  const winRate = totalLeads > 0 ? (leadsGanhos.length / totalLeads) * 100 : 0;

  // Metas e custos vêm das configurações manuais do portal (Dashboard).
  const [cfg] = await db.select().from(settingsTable).where(eq(settingsTable.ownerId, oid)).orderBy(desc(settingsTable.id)).limit(1);
  const metaAlvo = cfg?.metaMensal ?? META_ALVO_DEFAULT;
  const custoMarketing = cfg ? parseFloat(cfg.custoMarketing) : 5000;
  const mrr = cfg ? parseFloat(cfg.mrr) : 0;
  const metaLeads = cfg?.metaLeads ?? 0;
  const metaReunioes = cfg?.metaReunioes ?? 0;

  const leadsPorEstagio = totalLeads || 1;
  const cac = custoMarketing / leadsPorEstagio;
  const ltv = leadsGanhos.length > 0 ? (receitaLeads / leadsGanhos.length) * 3 : 0;
  // ROI real: LTV ÷ CAC (mesma definição exibida no tooltip do painel).
  // Sem dados suficientes (nenhum lead ganho ou CAC zerado), o ROI é 0 — nada de valor fictício.
  const roi = cac > 0 && ltv > 0 ? ltv / cac : 0;

  const metaAtual = receitaTotal;
  const metaPct = metaAlvo > 0 ? Math.min(100, Math.floor((metaAtual / metaAlvo) * 100)) : 0;
  const falta = Math.max(0, metaAlvo - metaAtual);
  const ratio = metaAlvo > 0 ? falta / metaAlvo : 0;

  res.json({
    total_leads: totalLeads,
    leads_ganhos: leadsGanhos.length,
    receita_total: receitaTotal,
    ticket_medio: ticketMedio,
    win_rate: Math.round(winRate * 10) / 10,
    cac: Math.floor(cac),
    ltv: Math.floor(ltv),
    roi: Math.round(roi * 10) / 10,
    mrr,
    meta_alvo: metaAlvo,
    meta_atual: metaAtual,
    meta_pct: metaPct,
    meta_leads: metaLeads,
    meta_reunioes: metaReunioes,
    calls_necessarias: Math.ceil(ratio * 120),
    demos_necessarias: Math.ceil(ratio * 25),
  });
});

router.get("/analytics/funnel", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const leads = await db.select().from(leadsTable).where(eq(leadsTable.ownerId, oid));
  const lists = await db.select().from(boardListsTable).where(eq(boardListsTable.ownerId, oid)).orderBy(asc(boardListsTable.position), asc(boardListsTable.id));

  // Funil baseado nas listas customizáveis do Kanban. Sem listas ainda, cai no
  // modelo legado por estágio para não quebrar portais antigos.
  if (lists.length === 0) {
    const estagios = ["prospeccao", "qualificado", "negociacao", "ganho"] as const;
    const nomes: Record<string, string> = { prospeccao: "Prospecção", qualificado: "Qualificado", negociacao: "Negociação", ganho: "WIN" };
    res.json(estagios.map((estagio) => {
      const grp = leads.filter((l) => l.estagio === estagio);
      return { list_id: null, estagio, title: nomes[estagio], color: "#00e5ff", is_won: estagio === "ganho", count: grp.length, valor_total: grp.reduce((a, l) => a + parseFloat(l.valor), 0) };
    }));
    return;
  }

  const funnel = lists.map((list) => {
    const grp = leads.filter((l) => l.listId === list.id);
    return {
      list_id: list.id,
      estagio: list.title,
      title: list.title,
      color: list.color,
      is_won: list.isWon,
      count: grp.length,
      valor_total: grp.reduce((acc, l) => acc + parseFloat(l.valor), 0),
    };
  });

  res.json(funnel);
});

export default router;
