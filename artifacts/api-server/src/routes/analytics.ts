import { Router, type IRouter } from "express";
import { eq, and, asc, desc, gte } from "drizzle-orm";
import { db, leadsTable, sellersTable, settingsTable, boardListsTable, leadHistoryTable, metricSnapshotsTable, salesTable, productsTable } from "@workspace/db";
import { soGestao } from "../lib/portas-da-gestao";
import { lerCentavos } from "../lib/precificacao-regras";
import { margemDoMes } from "../lib/margem-dashboard-regras";
import { ownerId } from "../lib/tenant";
import { ritmoDoMes, ehGanho, noMesDe } from "../lib/painel";

const router: IRouter = Router();

// As leituras de cada rota saem JUNTAS (Promise.all): com o banco longe do
// servidor, cada ida ao banco custa um vaivém inteiro (~120 ms em produção), e
// as consultas daqui não dependem umas das outras. Uma após a outra, o Dashboard
// esperava 8 vaivéns só no /analytics.

const META_ALVO_DEFAULT = 100000;

// "2026-09" — chave do mês corrente, usada pra "fotografar" as métricas
// calculadas (ver metric_snapshots.ts pro porquê disso existir).
function currentYearMonth(): string {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}
function previousYearMonth(): string {
  const d = new Date();
  d.setUTCDate(1); // evita bug de "dia 31" ao voltar um mês
  d.setUTCMonth(d.getUTCMonth() - 1);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}
// Variação percentual segura (evita divisão por zero / Infinity).
function pctChange(atual: number, anterior: number | null | undefined): number | null {
  if (anterior == null || !Number.isFinite(anterior) || anterior === 0) return null;
  return Math.round(((atual - anterior) / Math.abs(anterior)) * 1000) / 10;
}

// Atualiza (upsert) o snapshot do mês corrente com os valores AO VIVO
// calculados agora, e devolve o snapshot do mês ANTERIOR (se existir) pra
// virar a base da comparação MoM. Ver o comentário no schema pro porquê de
// não dar pra fazer isso sem essa tabela.
function lerRetratos(oid: number) {
  return Promise.all([
    db.select().from(metricSnapshotsTable)
      .where(and(eq(metricSnapshotsTable.ownerId, oid), eq(metricSnapshotsTable.yearMonth, currentYearMonth()))),
    db.select().from(metricSnapshotsTable)
      .where(and(eq(metricSnapshotsTable.ownerId, oid), eq(metricSnapshotsTable.yearMonth, previousYearMonth()))),
  ]);
}

async function upsertSnapshotAndGetPrevious(
  oid: number,
  metrics: { mrr: number; cac: number; ltv: number; roi: number; churnRate: number | null; receita: number },
  // Os dois retratos (o deste mês e o do anterior), lidos junto com o resto.
  retratos: [Array<typeof metricSnapshotsTable.$inferSelect>, Array<typeof metricSnapshotsTable.$inferSelect>],
) {
  const ym = currentYearMonth();
  const [existing] = retratos[0];
  const values = {
    mrr: String(metrics.mrr),
    cac: String(metrics.cac),
    ltv: String(metrics.ltv),
    roi: String(metrics.roi),
    churnRate: metrics.churnRate != null ? String(metrics.churnRate) : null,
    receita: String(metrics.receita),
  };
  if (existing) {
    await db.update(metricSnapshotsTable).set(values).where(eq(metricSnapshotsTable.id, existing.id));
  } else {
    await db.insert(metricSnapshotsTable).values({ ownerId: oid, yearMonth: ym, ...values });
  }

  const [prev] = retratos[1];
  return prev ?? null;
}

router.get("/analytics", async (req, res): Promise<void> => {
  const oid = ownerId(req);

  // "Ganho" = card em uma lista marcada como is_won. Fallback para o estágio
  // legado quando o portal ainda não tem listas criadas.
  const [leads, wonLists, sellers, [cfg], retratos] = await Promise.all([
    db.select().from(leadsTable).where(eq(leadsTable.ownerId, oid)),
    db.select({ id: boardListsTable.id }).from(boardListsTable).where(and(eq(boardListsTable.ownerId, oid), eq(boardListsTable.isWon, true))),
    db.select().from(sellersTable).where(eq(sellersTable.ownerId, oid)),
    // Metas e custos vêm das configurações manuais do portal (Dashboard).
    db.select().from(settingsTable).where(eq(settingsTable.ownerId, oid)).orderBy(desc(settingsTable.id)).limit(1),
    lerRetratos(oid),
  ]);
  const wonSet = new Set(wonLists.map((l) => l.id));

  const totalLeads = leads.length;
  const leadsGanhos = leads.filter((l) => (wonSet.size > 0 ? l.listId != null && wonSet.has(l.listId) : l.estagio === "ganho"));
  const receitaLeads = leadsGanhos.reduce((acc, l) => acc + parseFloat(l.valor), 0);

  const receitaEquipe = sellers.reduce((acc, s) => acc + parseFloat(s.revenue), 0);

  const receitaTotal = receitaLeads + receitaEquipe;
  const ticketMedio = leadsGanhos.length > 0 ? receitaLeads / leadsGanhos.length : 0;
  const winRate = totalLeads > 0 ? (leadsGanhos.length / totalLeads) * 100 : 0;

  const metaAlvo = cfg?.metaMensal ?? META_ALVO_DEFAULT;
  const custoMarketing = cfg ? parseFloat(cfg.custoMarketing) : 5000;
  // A meta e o investimento só valem quando a empresa os informou (ver
  // schema/settings.ts): o número com que a coluna nasce não é dela.
  const metaDefinida = cfg?.metaDefinida === true;
  const custoDefinido = cfg?.custoDefinido === true;
  const mrr = cfg ? parseFloat(cfg.mrr) : 0;
  const metaLeads = cfg?.metaLeads ?? 0;
  const metaReunioes = cfg?.metaReunioes ?? 0;
  const churnRate = cfg?.churnRate != null ? parseFloat(cfg.churnRate) : null;

  // CAC real: custo de marketing ÷ clientes efetivamente conquistados (WIN),
  // não o total de leads no funil (isso diluiria o custo e mostraria um valor
  // artificialmente baixo). Sem cliente ganho ainda, CAC fica 0 — mesma lógica do LTV abaixo.
  const cac = custoDefinido && leadsGanhos.length > 0 ? custoMarketing / leadsGanhos.length : 0;
  const ltv = leadsGanhos.length > 0 ? (receitaLeads / leadsGanhos.length) * 3 : 0;
  // ROI real: LTV ÷ CAC (mesma definição exibida no tooltip do painel).
  // Sem dados suficientes (nenhum lead ganho ou CAC zerado), o ROI é 0 — nada de valor fictício.
  const roi = cac > 0 && ltv > 0 ? ltv / cac : 0;

  const metaAtual = receitaTotal;
  const metaPct = metaAlvo > 0 ? Math.min(100, Math.floor((metaAtual / metaAlvo) * 100)) : 0;
  const falta = Math.max(0, metaAlvo - metaAtual);
  const ratio = metaAlvo > 0 ? falta / metaAlvo : 0;

  const cacArredondado = Math.floor(cac);
  const ltvArredondado = Math.floor(ltv);
  const roiArredondado = Math.round(roi * 10) / 10;

  // "Fotografa" o mês corrente e busca o snapshot do mês anterior (se
  // existir) pra calcular as variações MoM dos cards do Dashboard.
  const prevSnapshot = await upsertSnapshotAndGetPrevious(oid, {
    mrr,
    cac: cacArredondado,
    ltv: ltvArredondado,
    roi: roiArredondado,
    churnRate,
    receita: receitaTotal,
  }, retratos);
  const mom = {
    mrr_pct: pctChange(mrr, prevSnapshot ? parseFloat(prevSnapshot.mrr) : null),
    cac_pct: pctChange(cacArredondado, prevSnapshot ? parseFloat(prevSnapshot.cac) : null),
    ltv_pct: pctChange(ltvArredondado, prevSnapshot ? parseFloat(prevSnapshot.ltv) : null),
    roi_pct: pctChange(roiArredondado, prevSnapshot ? parseFloat(prevSnapshot.roi) : null),
    churn_pct: pctChange(churnRate ?? 0, prevSnapshot?.churnRate != null ? parseFloat(prevSnapshot.churnRate) : null),
    receita_pct: pctChange(receitaTotal, prevSnapshot ? parseFloat(prevSnapshot.receita) : null),
    // Sem snapshot do mês anterior (primeiro mês desde que essa comparação
    // existe, ou portal novo) — o frontend mostra "sem dado anterior" em vez
    // de inventar uma variação.
    sem_mes_anterior: !prevSnapshot,
  };

  res.json({
    total_leads: totalLeads,
    leads_ganhos: leadsGanhos.length,
    receita_total: receitaTotal,
    ticket_medio: ticketMedio,
    win_rate: Math.round(winRate * 10) / 10,
    // Sem o investimento informado, CAC e ROI não existem: null, e a tela
    // pede o número em vez de mostrar um "R$ 0 ✓ OK".
    cac: custoDefinido ? cacArredondado : null,
    ltv: ltvArredondado,
    roi: custoDefinido ? roiArredondado : null,
    custo_definido: custoDefinido,
    mrr,
    churn_rate: churnRate,
    mom,
    // Nenhuma lista do Kanban está marcada como "Ganho" ainda — win rate, CAC,
    // LTV e ROI ficam zerados mesmo com negócios reais fechados, porque não há
    // como saber qual coluna representa "fechado". O frontend usa isso pra
    // mostrar um aviso acionável em vez de um R$0 sem explicação.
    sem_lista_ganho: wonSet.size === 0,
    meta_alvo: metaAlvo,
    meta_definida: metaDefinida,
    meta_atual: metaAtual,
    meta_pct: metaPct,
    meta_leads: metaLeads,
    meta_reunioes: metaReunioes,
    calls_necessarias: Math.ceil(ratio * 120),
    demos_necessarias: Math.ceil(ratio * 25),
  });
});

// Métricas de diagnóstico do funil pro Dashboard: ciclo médio de vendas,
// velocidade de resposta a lead novo, forecast ponderado por estágio e
// leads parados/esquecidos. Calculadas em cima dos dados reais que já
// existem (leads, lead_history, board_lists) — nenhum dado fictício.
router.get("/analytics/insights", async (req, res): Promise<void> => {
  const oid = ownerId(req);

  const [leads, lists, history] = await Promise.all([
    db.select().from(leadsTable).where(eq(leadsTable.ownerId, oid)),
    db
      .select()
      .from(boardListsTable)
      .where(eq(boardListsTable.ownerId, oid))
      .orderBy(asc(boardListsTable.position), asc(boardListsTable.id)),
    db
      .select({ leadId: leadHistoryTable.leadId, createdAt: leadHistoryTable.createdAt })
      .from(leadHistoryTable)
      .where(eq(leadHistoryTable.ownerId, oid)),
  ]);
  const wonSet = new Set(lists.filter((l) => l.isWon).map((l) => l.id));
  const lostSet = new Set(lists.filter((l) => l.isLost).map((l) => l.id));

  // Ciclo médio de vendas: dias entre a criação do lead e closed_at, só em
  // negócios realmente fechados (closed_at setado — ver leads.ts/board.ts).
  const ganhos = leads.filter((l) => l.closedAt != null && (wonSet.size > 0 ? l.listId != null && wonSet.has(l.listId) : l.estagio === "ganho"));
  const ciclosDias = ganhos
    .map((l) => (new Date(l.closedAt as unknown as string).getTime() - new Date(l.dataCriacao as unknown as string).getTime()) / 86400000)
    .filter((d) => Number.isFinite(d) && d >= 0);
  const cicloMedioDias = ciclosDias.length ? Math.round((ciclosDias.reduce((a, b) => a + b, 0) / ciclosDias.length) * 10) / 10 : null;

  // Velocidade de resposta: horas entre a criação do lead e o 1º registro em
  // lead_history (nota, ligação, e-mail, whatsapp, mudança de estágio...).
  // Leads sem nenhum histórico ainda não entram na média (não há como saber
  // se "não foram respondidos" ou se simplesmente não geraram histórico).
  const primeiroHistorico = new Map<number, number>();
  for (const h of history) {
    const t = new Date(h.createdAt as unknown as string).getTime();
    const cur = primeiroHistorico.get(h.leadId);
    if (cur === undefined || t < cur) primeiroHistorico.set(h.leadId, t);
  }
  const respostasHoras: number[] = [];
  for (const l of leads) {
    // O negócio que chegou de uma migração (HubSpot, planilha) já nasceu
    // atendido lá: a data de criação é de anos atrás e o primeiro registro é
    // a importação. Ele não diz nada sobre a velocidade de resposta do time.
    if (l.importacaoId != null) continue;
    const t = primeiroHistorico.get(l.id);
    if (t === undefined) continue;
    const horas = (t - new Date(l.dataCriacao as unknown as string).getTime()) / 3600000;
    if (Number.isFinite(horas) && horas >= 0) respostasHoras.push(horas);
  }
  const velocidadeRespostaHoras = respostasHoras.length ? Math.round((respostasHoras.reduce((a, b) => a + b, 0) / respostasHoras.length) * 10) / 10 : null;

  // Forecast ponderado: soma do valor de cada negócio ainda aberto × um peso
  // conforme a posição da lista no funil (listas mais perto do fim pesam
  // mais). É uma estimativa, não uma promessa — por isso o rótulo no
  // frontend deixa claro que é "ponderado pelo estágio".
  //
  // Negócio PERDIDO não é aberto: antes ele entrava na conta (e com peso
  // alto, porque a lista Perdido costuma ficar no fim do quadro), e um lead
  // de R$ 50 mil perdido inflava a previsão do mês como se ainda fosse fechar.
  const abertas = lists.filter((l) => !l.isWon && !l.isLost);
  const maxPos = abertas.length ? Math.max(...abertas.map((l) => l.position)) : 0;
  const pesoLista = new Map<number, number>();
  for (const l of abertas) pesoLista.set(l.id, maxPos > 0 ? (l.position + 1) / (maxPos + 1) : 0.5);
  let forecastPonderado = 0;
  for (const l of leads) {
    if (l.listId == null || wonSet.has(l.listId) || lostSet.has(l.listId)) continue;
    forecastPonderado += parseFloat(l.valor) * (pesoLista.get(l.listId) ?? 0.3);
  }

  // Leads parados: em lista aberta (nem ganha, nem perdida — negócio fechado
  // não está "parado", está encerrado), sem nenhuma atividade registrada (nem
  // mudança de estágio) há mais de 7 dias. Usa o último lead_history como
  // "última atividade"; sem nenhum histórico, cai pra data de criação.
  //
  // Priorização: não adianta ordenar só por tempo parado — um lead de R$500
  // parado há 20 dias não é tão urgente quanto um de R$50.000 parado há 10.
  // "prioridade" combina os dois (valor × dias parado) pra subir no topo o
  // que representa mais risco de receita perdida, não só o mais antigo.
  const LIMIAR_DIAS = 7;
  const ultimoHistorico = new Map<number, number>();
  for (const h of history) {
    const t = new Date(h.createdAt as unknown as string).getTime();
    const cur = ultimoHistorico.get(h.leadId);
    if (cur === undefined || t > cur) ultimoHistorico.set(h.leadId, t);
  }
  const agora = Date.now();
  const listTitleById = new Map(lists.map((l) => [l.id, l.title]));
  const parados = leads
    .filter((l) => l.listId != null && !wonSet.has(l.listId) && !lostSet.has(l.listId))
    .map((l) => {
      const ultima = ultimoHistorico.get(l.id) ?? new Date(l.dataCriacao as unknown as string).getTime();
      const diasParado = Math.floor((agora - ultima) / 86400000);
      const valor = parseFloat(l.valor) || 0;
      return {
        id: l.id,
        nome: l.nome,
        empresa: l.empresa,
        valor,
        dias_parado: diasParado,
        prioridade: valor * diasParado,
        lista: l.listId != null ? listTitleById.get(l.listId) ?? "" : "",
      };
    })
    .filter((l) => l.dias_parado >= LIMIAR_DIAS)
    .sort((a, b) => b.prioridade - a.prioridade);
  const valorParadoTotal = parados.reduce((acc, l) => acc + l.valor, 0);

  res.json({
    ciclo_medio_dias: cicloMedioDias,
    ciclo_medio_amostra: ciclosDias.length,
    velocidade_resposta_horas: velocidadeRespostaHoras,
    velocidade_resposta_amostra: respostasHoras.length,
    forecast_ponderado: Math.round(forecastPonderado),
    leads_parados_count: parados.length,
    leads_parados: parados.slice(0, 30),
    valor_parado_total: Math.round(valorParadoTotal),
  });
});

// Desempenho por Vendedor — as mesmas métricas de diagnóstico do funil
// (ciclo médio, velocidade de resposta, win rate, leads parados), só que
// abertas por vendedor em vez de um número só da equipe inteira. Pensado
// pra um gestor identificar quem está com o ciclo mais longo, respondendo
// devagar, ou acumulando leads parados — não só quem vendeu mais.
router.get("/analytics/by-seller", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const [leads, sellers, lists, history] = await Promise.all([
    db.select().from(leadsTable).where(eq(leadsTable.ownerId, oid)),
    db.select().from(sellersTable).where(eq(sellersTable.ownerId, oid)),
    db.select().from(boardListsTable).where(eq(boardListsTable.ownerId, oid)),
    db
      .select({ leadId: leadHistoryTable.leadId, createdAt: leadHistoryTable.createdAt })
      .from(leadHistoryTable)
      .where(eq(leadHistoryTable.ownerId, oid)),
  ]);
  const wonSet = new Set(lists.filter((l) => l.isWon).map((l) => l.id));
  const lostSet = new Set(lists.filter((l) => l.isLost).map((l) => l.id));

  const primeiroHistorico = new Map<number, number>();
  const ultimoHistorico = new Map<number, number>();
  for (const h of history) {
    const t = new Date(h.createdAt as unknown as string).getTime();
    const cur1 = primeiroHistorico.get(h.leadId);
    if (cur1 === undefined || t < cur1) primeiroHistorico.set(h.leadId, t);
    const cur2 = ultimoHistorico.get(h.leadId);
    if (cur2 === undefined || t > cur2) ultimoHistorico.set(h.leadId, t);
  }
  const agora = Date.now();

  const rows = sellers
    .map((s) => {
      const meus = leads.filter((l) => l.sellerId === s.id);
      const total = meus.length;
      const ganhos = meus.filter((l) => l.closedAt != null && (wonSet.size > 0 ? l.listId != null && wonSet.has(l.listId) : l.estagio === "ganho"));
      const receita = ganhos.reduce((acc, l) => acc + parseFloat(l.valor), 0);
      const winRate = total > 0 ? (ganhos.length / total) * 100 : 0;

      const ciclosDias = ganhos
        .map((l) => (new Date(l.closedAt as unknown as string).getTime() - new Date(l.dataCriacao as unknown as string).getTime()) / 86400000)
        .filter((d) => Number.isFinite(d) && d >= 0);
      const cicloMedioDias = ciclosDias.length ? Math.round((ciclosDias.reduce((a, b) => a + b, 0) / ciclosDias.length) * 10) / 10 : null;

      const respostasHoras: number[] = [];
      for (const l of meus) {
        if (l.importacaoId != null) continue; // veio de uma migração (ver /analytics/insights)
        const t = primeiroHistorico.get(l.id);
        if (t === undefined) continue;
        const horas = (t - new Date(l.dataCriacao as unknown as string).getTime()) / 3600000;
        if (Number.isFinite(horas) && horas >= 0) respostasHoras.push(horas);
      }
      const velocidadeRespostaHoras = respostasHoras.length ? Math.round((respostasHoras.reduce((a, b) => a + b, 0) / respostasHoras.length) * 10) / 10 : null;

      const leadsParadosCount = meus.filter((l) => {
        if (l.listId == null || wonSet.has(l.listId) || lostSet.has(l.listId)) return false;
        const ultima = ultimoHistorico.get(l.id) ?? new Date(l.dataCriacao as unknown as string).getTime();
        return Math.floor((agora - ultima) / 86400000) >= 7;
      }).length;

      return {
        seller_id: s.id,
        seller_name: s.name,
        leads_total: total,
        leads_ganhos: ganhos.length,
        win_rate: Math.round(winRate * 10) / 10,
        receita: Math.round(receita),
        ciclo_medio_dias: cicloMedioDias,
        velocidade_resposta_horas: velocidadeRespostaHoras,
        leads_parados_count: leadsParadosCount,
      };
    })
    .sort((a, b) => b.receita - a.receita);

  res.json(rows);
});

// Gargalo por Etapa — quanto tempo, em média, um negócio fica parado em cada
// coluna do Kanban antes de sair dela (pra outra etapa, pra Ganho ou pra
// Perdido). Reconstituído a partir das transições registradas em
// lead_history (tipo "estagio", gravadas em /leads/move e na criação
// de um lead já numa lista) — só entram passagens COMPLETAS (entrou numa
// etapa E já saiu dela); a etapa atual de um lead ainda parado nela não
// conta, porque ainda não sabemos quando ele vai sair.
//
// Como essa marcação começou a ser gravada agora, etapas com pouco
// movimento recente aparecem com "amostra" baixa — o frontend avisa quando
// não há dados suficientes em vez de mostrar uma média sem sentido.
router.get("/analytics/gargalo", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const [lists, historico] = await Promise.all([
    db.select().from(boardListsTable).where(eq(boardListsTable.ownerId, oid)).orderBy(asc(boardListsTable.position), asc(boardListsTable.id)),
    db
      .select({ leadId: leadHistoryTable.leadId, titulo: leadHistoryTable.titulo, createdAt: leadHistoryTable.createdAt })
      .from(leadHistoryTable)
      .where(and(eq(leadHistoryTable.ownerId, oid), eq(leadHistoryTable.tipo, "estagio")))
      .orderBy(asc(leadHistoryTable.leadId), asc(leadHistoryTable.createdAt)),
  ]);

  const porLead = new Map<number, { titulo: string; createdAt: Date }[]>();
  for (const h of historico) {
    const arr = porLead.get(h.leadId) ?? [];
    arr.push({ titulo: h.titulo, createdAt: new Date(h.createdAt as unknown as string) });
    porLead.set(h.leadId, arr);
  }

  const diasPorEtapa = new Map<string, number[]>();
  for (const transicoes of porLead.values()) {
    for (let i = 0; i < transicoes.length - 1; i++) {
      const dias = (transicoes[i + 1].createdAt.getTime() - transicoes[i].createdAt.getTime()) / 86400000;
      if (!Number.isFinite(dias) || dias < 0) continue;
      const arr = diasPorEtapa.get(transicoes[i].titulo) ?? [];
      arr.push(dias);
      diasPorEtapa.set(transicoes[i].titulo, arr);
    }
  }

  const MIN_AMOSTRA_CONFIAVEL = 3;
  const resultado = lists.map((l) => {
    const arr = diasPorEtapa.get(l.title) ?? [];
    const media = arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : null;
    return {
      list_id: l.id,
      estagio: l.title,
      color: l.color,
      is_won: l.isWon,
      is_lost: l.isLost,
      dias_medios: arr.length >= MIN_AMOSTRA_CONFIAVEL ? media : null,
      amostra: arr.length,
    };
  });

  res.json(resultado);
});

// Coorte de Leads — agrupa os leads pelo MÊS EM QUE ENTRARAM no funil
// (data_criacao) e mostra o que aconteceu com cada turma até hoje: quantos já
// ganharam, quantos já perderam, quantos ainda estão em andamento. Diferente
// do "% Funil" (que é uma fotografia do funil agora, sem considerar quando
// cada lead entrou), isso mostra se as turmas mais recentes estão convertendo
// melhor ou pior que as antigas — com a ressalva natural de que turmas muito
// recentes ainda não tiveram tempo de fechar (frontend explica isso).
router.get("/analytics/cohort", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const [leads, lists] = await Promise.all([
    db.select().from(leadsTable).where(eq(leadsTable.ownerId, oid)),
    db.select().from(boardListsTable).where(eq(boardListsTable.ownerId, oid)),
  ]);
  const wonSet = new Set(lists.filter((l) => l.isWon).map((l) => l.id));
  const lostSet = new Set(lists.filter((l) => l.isLost).map((l) => l.id));
  const isGanho = (l: (typeof leads)[number]) => (wonSet.size > 0 ? l.listId != null && wonSet.has(l.listId) : l.estagio === "ganho");
  const isPerdido = (l: (typeof leads)[number]) => lostSet.size > 0 && l.listId != null && lostSet.has(l.listId);

  const meses: { ym: string; label: string }[] = [];
  const base = new Date();
  base.setUTCDate(1);
  for (let i = 5; i >= 0; i--) {
    const d = new Date(base);
    d.setUTCMonth(d.getUTCMonth() - i);
    meses.push({ ym: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`, label: d.toLocaleDateString("pt-BR", { month: "short", year: "2-digit", timeZone: "UTC" }).replace(".", "") });
  }
  const porMes = new Map<string, { entraram: number; ganhos: number; ganhosValor: number; perdidos: number; emAndamento: number }>(
    meses.map((m) => [m.ym, { entraram: 0, ganhos: 0, ganhosValor: 0, perdidos: 0, emAndamento: 0 }]),
  );
  for (const l of leads) {
    const d = new Date(l.dataCriacao as unknown as string);
    const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    const bucket = porMes.get(ym);
    if (!bucket) continue; // fora da janela dos últimos 6 meses
    bucket.entraram += 1;
    if (isGanho(l)) {
      bucket.ganhos += 1;
      bucket.ganhosValor += parseFloat(l.valor);
    } else if (isPerdido(l)) {
      bucket.perdidos += 1;
    } else {
      bucket.emAndamento += 1;
    }
  }

  res.json(
    meses.map((m) => {
      const b = porMes.get(m.ym)!;
      const winRate = b.entraram > 0 ? Math.round((b.ganhos / b.entraram) * 1000) / 10 : null;
      return {
        mes: m.label,
        ym: m.ym,
        entraram: b.entraram,
        ganhos: b.ganhos,
        ganhos_valor: Math.round(b.ganhosValor),
        perdidos: b.perdidos,
        em_andamento: b.emAndamento,
        win_rate: winRate,
      };
    }),
  );
});

// Evolução da Receita — últimos 6 meses (incluindo o corrente), somando o
// valor dos negócios GANHOS pelo mês em que closed_at caiu. Mesma definição
// de receita usada no resto do Dashboard (leads ganhos, não venda avulsa).
router.get("/analytics/revenue-trend", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const [leads, wonLists] = await Promise.all([
    db.select().from(leadsTable).where(eq(leadsTable.ownerId, oid)),
    db.select({ id: boardListsTable.id }).from(boardListsTable).where(and(eq(boardListsTable.ownerId, oid), eq(boardListsTable.isWon, true))),
  ]);
  const wonSet = new Set(wonLists.map((l) => l.id));
  const ganhos = leads.filter((l) => l.closedAt != null && (wonSet.size > 0 ? l.listId != null && wonSet.has(l.listId) : l.estagio === "ganho"));

  const meses: { ym: string; label: string }[] = [];
  const base = new Date();
  base.setUTCDate(1);
  for (let i = 5; i >= 0; i--) {
    const d = new Date(base);
    d.setUTCMonth(d.getUTCMonth() - i);
    meses.push({ ym: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`, label: d.toLocaleDateString("pt-BR", { month: "short", timeZone: "UTC" }).replace(".", "") });
  }
  const porMes = new Map<string, number>(meses.map((m) => [m.ym, 0]));
  for (const l of ganhos) {
    const d = new Date(l.closedAt as unknown as string);
    const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    if (porMes.has(ym)) porMes.set(ym, (porMes.get(ym) ?? 0) + parseFloat(l.valor));
  }
  res.json(meses.map((m) => ({ mes: m.label, ym: m.ym, receita: Math.round(porMes.get(m.ym) ?? 0) })));
});

// Ritmo da Meta — projeção de fechamento do mês com base no ritmo diário até
// agora, comparado com a meta mensal configurada (Configurações > Métricas).
// Pensado pra responder a pergunta de um gestor: "no ritmo atual, vamos bater
// a meta esse mês?" — não só "quanto já vendemos".
router.get("/analytics/goal-pace", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const [leads, wonLists, [cfg]] = await Promise.all([
    db.select().from(leadsTable).where(eq(leadsTable.ownerId, oid)),
    db.select({ id: boardListsTable.id }).from(boardListsTable).where(and(eq(boardListsTable.ownerId, oid), eq(boardListsTable.isWon, true))),
    db.select().from(settingsTable).where(eq(settingsTable.ownerId, oid)).orderBy(desc(settingsTable.id)).limit(1),
  ]);
  const wonSet = new Set(wonLists.map((l) => l.id));
  const ganhos = leads.filter((l) => ehGanho(l, wonSet));

  const metaMensal = cfg?.metaMensal ?? META_ALVO_DEFAULT;

  // A conta mora em lib/painel.ts (é a mesma do painel do vendedor). "sem_meta":
  // a empresa não definiu a meta — o número com que a coluna nasce não conta.
  // "sem_vendas": nunca fechou um negócio no JOE — está começando, não atrasada.
  const agora = new Date();
  const receitaMesAtual = ganhos
    .filter((l) => l.closedAt != null && noMesDe(new Date(l.closedAt as unknown as string), agora))
    .reduce((acc, l) => acc + parseFloat(l.valor), 0);
  res.json(ritmoDoMes(receitaMesAtual, cfg?.metaDefinida ? metaMensal : null, ganhos.length > 0, agora));
});

// Motivos de Perda — contagem e valor por categoria, só de negócios que
// realmente têm motivo registrado (ver leads.ts: capturado ao mover pra uma
// lista "Perdido").
router.get("/analytics/motivos-perda", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const [leads, sellers] = await Promise.all([
    db.select().from(leadsTable).where(and(eq(leadsTable.ownerId, oid))),
    db.select().from(sellersTable).where(eq(sellersTable.ownerId, oid)),
  ]);
  const perdidos = leads.filter((l) => l.motivoPerda != null);
  const LABELS: Record<string, string> = { preco: "Preço", concorrente: "Concorrente", timing: "Timing", sem_fit: "Sem fit", outro: "Outro" };
  const MOTIVOS = Object.keys(LABELS);
  const porMotivo = new Map<string, { count: number; valor: number }>();
  for (const l of perdidos) {
    const key = l.motivoPerda as string;
    const cur = porMotivo.get(key) ?? { count: 0, valor: 0 };
    cur.count += 1;
    cur.valor += parseFloat(l.valor);
    porMotivo.set(key, cur);
  }

  // Cruzamento por vendedor: pra um gestor ver se um vendedor específico está
  // perdendo desproporcionalmente por um motivo (ex.: sempre "Preço" — pode
  // ser falta de treino em negociação; sempre "Concorrente" — pode ser
  // posicionamento). Só entram vendedores com pelo menos 1 perda registrada.
  const sellerNameById = new Map<number, string>(sellers.map((s) => [s.id, s.name] as [number, string]));
  const porVendedorMap = new Map<string, { seller_id: number | null; seller_name: string; total: number; valor: number; motivos: Record<string, number> }>();
  for (const l of perdidos) {
    const sid = l.sellerId ?? null;
    const key = sid == null ? "sem_vendedor" : String(sid);
    const nome = sid == null ? "Sem vendedor" : sellerNameById.get(sid) ?? `Vendedor #${sid}`;
    const cur = porVendedorMap.get(key) ?? { seller_id: sid, seller_name: nome, total: 0, valor: 0, motivos: Object.fromEntries(MOTIVOS.map((m) => [m, 0])) };
    cur.total += 1;
    cur.valor += parseFloat(l.valor);
    const motivo = l.motivoPerda as string;
    cur.motivos[motivo] = (cur.motivos[motivo] ?? 0) + 1;
    porVendedorMap.set(key, cur);
  }

  res.json({
    total_perdidos: perdidos.length,
    // total de negócios em listas "Perdido" só é preciso via board_lists —
    // deixamos o frontend cruzar com /board/lists se quiser esse contexto.
    motivos: Array.from(porMotivo.entries()).map(([motivo, v]) => ({ motivo, label: LABELS[motivo] ?? motivo, count: v.count, valor: Math.round(v.valor) })).sort((a, b) => b.count - a.count),
    por_vendedor: Array.from(porVendedorMap.values())
      .map((v) => ({ ...v, valor: Math.round(v.valor) }))
      .sort((a, b) => b.total - a.total),
  });
});

// Origem dos Leads — volume e win rate por origem. Leads sem origem
// informada (a imensa maioria dos já cadastrados, já que o campo é novo)
// entram como "Não informado" em vez de sumir da conta.
router.get("/analytics/origem", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const [leads, wonLists] = await Promise.all([
    db.select().from(leadsTable).where(eq(leadsTable.ownerId, oid)),
    db.select({ id: boardListsTable.id }).from(boardListsTable).where(and(eq(boardListsTable.ownerId, oid), eq(boardListsTable.isWon, true))),
  ]);
  const wonSet = new Set(wonLists.map((l) => l.id));
  const isGanho = (l: (typeof leads)[number]) => (wonSet.size > 0 ? l.listId != null && wonSet.has(l.listId) : l.estagio === "ganho");

  const porOrigem = new Map<string, { total: number; ganhos: number; valor: number }>();
  for (const l of leads) {
    const key = (l.origem && l.origem.trim()) || "Não informado";
    const cur = porOrigem.get(key) ?? { total: 0, ganhos: 0, valor: 0 };
    cur.total += 1;
    if (isGanho(l)) {
      cur.ganhos += 1;
      cur.valor += parseFloat(l.valor);
    }
    porOrigem.set(key, cur);
  }
  res.json(
    Array.from(porOrigem.entries())
      .map(([origem, v]) => ({ origem, total: v.total, ganhos: v.ganhos, valor: Math.round(v.valor), win_rate: v.total > 0 ? Math.round((v.ganhos / v.total) * 1000) / 10 : 0 }))
      .sort((a, b) => b.total - a.total),
  );
});

router.get("/analytics/funnel", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const [leads, lists] = await Promise.all([
    db.select().from(leadsTable).where(eq(leadsTable.ownerId, oid)),
    db.select().from(boardListsTable).where(eq(boardListsTable.ownerId, oid)).orderBy(asc(boardListsTable.position), asc(boardListsTable.id)),
  ]);

  // Funil baseado nas listas customizáveis do Kanban. Sem listas ainda, cai no
  // modelo legado por estágio para não quebrar portais antigos.
  if (lists.length === 0) {
    const estagios = ["prospeccao", "qualificado", "negociacao", "ganho"] as const;
    const nomes: Record<string, string> = { prospeccao: "Prospecção", qualificado: "Qualificado", negociacao: "Negociação", ganho: "WIN" };
    let prevCountLegado: number | null = null;
    res.json(estagios.map((estagio) => {
      const grp = leads.filter((l) => l.estagio === estagio);
      const count = grp.length;
      const conversao_pct = prevCountLegado == null || prevCountLegado === 0 ? null : Math.round((count / prevCountLegado) * 1000) / 10;
      prevCountLegado = count;
      return { list_id: null, estagio, title: nomes[estagio], color: "#00e5ff", is_won: estagio === "ganho", is_lost: false, count, valor_total: grp.reduce((a, l) => a + parseFloat(l.valor), 0), conversao_pct };
    }));
    return;
  }

  // Conversão por etapa: % de leads na etapa atual em relação à etapa anterior
  // (mesma ordem visual do Kanban, por position). Propositalmente NÃO é sobre o
  // total do funil (isso já existe na tela como "% Funil") — é o "quanto passa
  // de uma coluna pra próxima", pedido separado. null na 1ª etapa (não há
  // "anterior") e quando a etapa anterior está vazia (divisão por zero).
  // Listas terminais/de desfecho (Ganho, Perdido) NÃO entram na cadeia de
  // "etapa anterior" — elas não são um passo sequencial do funil, e misturá-las
  // por posição gera proporções sem sentido (ex.: Perdido/No-Show > 100%).
  let prevCount: number | null = null;
  const funnel = lists.map((list) => {
    const grp = leads.filter((l) => l.listId === list.id);
    const count = grp.length;
    const isTerminal = !!list.isWon || !!list.isLost;
    const conversao_pct = isTerminal || prevCount == null || prevCount === 0 ? null : Math.round((count / prevCount) * 1000) / 10;
    if (!isTerminal) prevCount = count;
    return {
      list_id: list.id,
      estagio: list.title,
      title: list.title,
      color: list.color,
      is_won: list.isWon,
      is_lost: list.isLost,
      count,
      valor_total: grp.reduce((acc, l) => acc + parseFloat(l.valor), 0),
      conversao_pct,
    };
  });

  res.json(funnel);
});

// GET /analytics/margem — a margem bruta do mês no Dashboard (issue #10): as
// vendas do mês com o custo do produto (aquisição + frete de entrada) e os
// produtos vendidos sem custo cadastrado, para o alerta. Só a gestão.
router.get("/analytics/margem", soGestao, async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const agora = new Date();
  const rows = await db
    .select({
      criadaEm: salesTable.createdAt, produtoId: salesTable.productId, produtoNome: salesTable.productName,
      quantidade: salesTable.quantity, valor: salesTable.value,
      custo: productsTable.custoAquisicao, frete: productsTable.freteEntrada, nomeAtual: productsTable.name,
    })
    .from(salesTable)
    .leftJoin(productsTable, and(eq(productsTable.id, salesTable.productId), eq(productsTable.ownerId, oid)))
    .where(and(eq(salesTable.ownerId, oid), gte(salesTable.createdAt, new Date(agora.getTime() - 32 * 86_400_000))));
  const vendas = rows.filter((r) => noMesDe(r.criadaEm, agora)).map((r) => {
    const custo = lerCentavos(r.custo);
    return {
      produtoId: r.produtoId, produtoNome: r.nomeAtual ?? r.produtoNome, quantidade: r.quantidade,
      valor: lerCentavos(r.valor) ?? 0,
      custoUnitario: custo == null ? null : custo + (lerCentavos(r.frete) ?? 0),
    };
  });
  res.json(margemDoMes(vendas));
});

export default router;
