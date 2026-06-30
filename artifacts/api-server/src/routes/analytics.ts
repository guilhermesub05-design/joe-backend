import { Router, type IRouter } from "express";
import { eq, sum, count } from "drizzle-orm";
import { db, leadsTable, sellersTable } from "@workspace/db";

const router: IRouter = Router();

const META_ALVO = 100000;

router.get("/analytics", async (_req, res): Promise<void> => {
  const leads = await db.select().from(leadsTable);

  const totalLeads = leads.length;
  const leadsGanhos = leads.filter((l) => l.estagio === "ganho");
  const receitaLeads = leadsGanhos.reduce((acc, l) => acc + parseFloat(l.valor), 0);

  const sellers = await db.select().from(sellersTable);
  const receitaEquipe = sellers.reduce((acc, s) => acc + parseFloat(s.revenue), 0);

  const receitaTotal = receitaLeads + receitaEquipe;
  const ticketMedio = leadsGanhos.length > 0 ? receitaLeads / leadsGanhos.length : 0;
  const winRate = totalLeads > 0 ? (leadsGanhos.length / totalLeads) * 100 : 0;

  const leadsPorEstagio = totalLeads || 1;
  const cac = 5000 / leadsPorEstagio;
  const ltv = leadsGanhos.length > 0 ? (receitaLeads / leadsGanhos.length) * 3 : 0;
  const roi = receitaTotal > 0 ? Math.max(1.2, receitaTotal / 15000) : 1.2;

  const metaAtual = receitaTotal;
  const metaPct = Math.min(100, Math.floor((metaAtual / META_ALVO) * 100));
  const falta = Math.max(0, META_ALVO - metaAtual);
  const ratio = falta / META_ALVO;

  res.json({
    total_leads: totalLeads,
    leads_ganhos: leadsGanhos.length,
    receita_total: receitaTotal,
    ticket_medio: ticketMedio,
    win_rate: Math.round(winRate * 10) / 10,
    cac: Math.floor(cac),
    ltv: Math.floor(ltv),
    roi: Math.round(roi * 10) / 10,
    meta_alvo: META_ALVO,
    meta_atual: metaAtual,
    meta_pct: metaPct,
    calls_necessarias: Math.ceil(ratio * 120),
    demos_necessarias: Math.ceil(ratio * 25),
  });
});

router.get("/analytics/funnel", async (_req, res): Promise<void> => {
  const estagios = ["prospeccao", "qualificado", "negociacao", "ganho"] as const;
  const leads = await db.select().from(leadsTable);

  const funnel = estagios.map((estagio) => {
    const leadsNoEstagio = leads.filter((l) => l.estagio === estagio);
    const valorTotal = leadsNoEstagio.reduce((acc, l) => acc + parseFloat(l.valor), 0);
    return {
      estagio,
      count: leadsNoEstagio.length,
      valor_total: valorTotal,
    };
  });

  res.json(funnel);
});

export default router;
