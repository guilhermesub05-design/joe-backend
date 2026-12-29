import { Router, type IRouter, type Request } from "express";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { db, pool, mktCampanhasTable, mktGastosTable, settingsTable, auditLogsTable, type MktCampanha } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { hojeEmBrasilia, dataBr, reais } from "../lib/financeiro-regras";
import { decimalDoBanco, lerDecimal } from "../lib/precificacao-regras";
import { CANAIS, lerCampanha, lerGasto, lerPeriodo, lerCsvDeAnuncios, indicadores, slugUtm, type Canal, ehCanal } from "../lib/marketing-regras";

// ─────────────────────────────────────────────────────────────────────────────
// O portal de Marketing & Tráfego
//
// Só quem tem o módulo "marketing" (e o plano que o inclui) — conferido em
// routes/index.ts. É a visão da AQUISIÇÃO, da empresa inteira: quanto foi
// gasto, quantos leads cada campanha trouxe, a que custo, e quantos viraram
// cliente. Os valores dos negócios entram só somados (receita, ROAS); o
// detalhe do funil continua no Kanban, com o alcance de cada um.
// ─────────────────────────────────────────────────────────────────────────────
const router: IRouter = Router();
const cent = (v: string | null | undefined) => (v === null || v === undefined ? 0 : lerDecimal(v, 2) ?? 0);
const quem = (req: Request) => req.user?.userId ?? null;
const operador = (req: Request) => req.user?.name ?? "Marketing";
async function auditar(oid: number, req: Request, evento: string, detalhes: string) {
  await db.insert(auditLogsTable).values({ ownerId: oid, operador: operador(req), evento, detalhes });
}
const campanhaParaTela = (c: MktCampanha) => ({ id: c.id, nome: c.nome, canal: c.canal, canal_nome: ehCanal(c.canal) ? CANAIS[c.canal].nome : c.canal, utm_campaign: c.utmCampaign, ativa: c.ativa });
const ehDuplicado = (err: unknown) => (err as { code?: string })?.code === "23505" || (err as { cause?: { code?: string } })?.cause?.code === "23505";

// ── O painel ────────────────────────────────────────────────────────────────
const SQL_RESUMO = `
WITH c AS (SELECT id, nome, canal, utm_campaign, ativa FROM mkt_campanhas WHERE owner_id = $1),
g AS (SELECT campanha_id, SUM(valor) AS inv FROM mkt_gastos WHERE owner_id = $1 AND data BETWEEN $2::date AND $3::date GROUP BY 1),
noperiodo AS (
  SELECT lower(utm_campaign) AS utm FROM leads WHERE owner_id = $1
    AND data_criacao >= ($2::date::timestamp AT TIME ZONE 'America/Sao_Paulo') AND data_criacao < (($3::date + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo')
),
l AS (SELECT utm, count(*)::int AS n FROM noperiodo WHERE utm IS NOT NULL GROUP BY 1),
ganhas AS (SELECT id FROM board_lists WHERE owner_id = $1 AND is_won),
w AS (
  SELECT lower(utm_campaign) AS utm, count(*)::int AS n, COALESCE(SUM(valor), 0)::text AS receita FROM leads
  WHERE owner_id = $1 AND utm_campaign IS NOT NULL AND closed_at IS NOT NULL
    AND closed_at >= ($2::date::timestamp AT TIME ZONE 'America/Sao_Paulo') AND closed_at < (($3::date + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo')
    AND (CASE WHEN EXISTS (SELECT 1 FROM ganhas) THEN list_id IN (SELECT id FROM ganhas) ELSE estagio = 'ganho' END)
  GROUP BY 1
)
SELECT
  (SELECT COALESCE(json_agg(json_build_object('id', c.id, 'nome', c.nome, 'canal', c.canal, 'utm', c.utm_campaign, 'ativa', c.ativa,
     'inv', COALESCE(g.inv, 0)::text, 'leads', COALESCE(l.n, 0), 'ganhos', COALESCE(w.n, 0), 'receita', COALESCE(w.receita, '0')) ORDER BY c.nome), '[]'::json)
   FROM c LEFT JOIN g ON g.campanha_id = c.id LEFT JOIN l ON l.utm = c.utm_campaign LEFT JOIN w ON w.utm = c.utm_campaign) AS campanhas,
  (SELECT count(*)::int FROM noperiodo) AS leads_total,
  (SELECT count(*)::int FROM noperiodo WHERE utm IS NOT NULL) AS leads_com_utm,
  (SELECT COALESCE(json_agg(json_build_object('utm', l.utm, 'leads', l.n) ORDER BY l.n DESC), '[]'::json)
   FROM l WHERE l.utm NOT IN (SELECT utm_campaign FROM c)) AS sem_campanha,
  (SELECT COALESCE(json_agg(json_build_object('data', d.data, 'inv', d.inv) ORDER BY d.data), '[]'::json)
   FROM (SELECT to_char(data, 'YYYY-MM-DD') AS data, SUM(valor)::text AS inv FROM mkt_gastos WHERE owner_id = $1 AND data BETWEEN $2::date AND $3::date GROUP BY 1) d) AS serie
`;

router.get("/marketing/resumo", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const hoje = hojeEmBrasilia();
  const p = lerPeriodo(req.query as Record<string, unknown>, hoje);
  if (!p.ok) { res.status(400).json({ error: p.erro }); return; }
  const { rows } = await pool.query(SQL_RESUMO, [oid, p.valor.de, p.valor.ate]);
  const r = rows[0] as { campanhas: { id: number; nome: string; canal: string; utm: string; ativa: boolean; inv: string; leads: number; ganhos: number; receita: string }[]; leads_total: number; leads_com_utm: number; sem_campanha: { utm: string; leads: number }[]; serie: { data: string; inv: string }[] };
  const campanhas = r.campanhas.map((c) => ({
    id: c.id, nome: c.nome, canal: c.canal, canal_nome: ehCanal(c.canal) ? CANAIS[c.canal].nome : c.canal, utm_campaign: c.utm, ativa: c.ativa,
    ...indicadores({ investimento: cent(c.inv), leads: c.leads, ganhos: c.ganhos, receita: cent(c.receita) }),
  })).filter((c) => c.ativa || c.investimento > 0 || c.leads > 0 || c.ganhos > 0)
    .sort((a, b) => b.investimento - a.investimento || b.leads - a.leads || a.nome.localeCompare(b.nome, "pt-BR"));
  const soma = (k: "investimento" | "leads" | "ganhos" | "receita") => campanhas.reduce((s, c) => s + c[k], 0);
  res.json({
    periodo: p.valor, hoje,
    totais: { ...indicadores({ investimento: soma("investimento"), leads: soma("leads"), ganhos: soma("ganhos"), receita: soma("receita") }), leads_total: r.leads_total, leads_com_utm: r.leads_com_utm },
    campanhas,
    sem_campanha: r.sem_campanha.slice(0, 10),
    serie: r.serie.map((x) => ({ data: x.data, investimento: cent(x.inv) })),
  });
});

// Os leads chegando agora: os últimos da empresa, com a campanha de cada um.
router.get("/marketing/recentes", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const { rows } = await pool.query(`
    SELECT l.id, l.nome, l.empresa, l.origem, l.utm_source, l.utm_medium, l.utm_campaign, l.data_criacao AS em,
           c.nome AS campanha, c.canal, bl.title AS etapa
    FROM leads l
    LEFT JOIN mkt_campanhas c ON c.owner_id = l.owner_id AND c.utm_campaign = lower(l.utm_campaign)
    LEFT JOIN board_lists bl ON bl.id = l.list_id AND bl.owner_id = l.owner_id
    WHERE l.owner_id = $1 ORDER BY l.data_criacao DESC, l.id DESC LIMIT 15`, [oid]);
  res.json(rows.map((x) => ({
    id: x.id, nome: x.nome, empresa: x.empresa, origem: x.origem, utm_source: x.utm_source, utm_medium: x.utm_medium, utm_campaign: x.utm_campaign,
    em: x.em, campanha: x.campanha, canal: x.canal, canal_nome: ehCanal(x.canal) ? CANAIS[x.canal as Canal].nome : null, etapa: x.etapa,
  })));
});

// ── As campanhas ────────────────────────────────────────────────────────────
router.get("/marketing/campanhas", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const { rows } = await pool.query(`
    SELECT c.*, COALESCE(SUM(g.valor), 0)::text AS total, to_char(MAX(g.data), 'YYYY-MM-DD') AS ultimo
    FROM mkt_campanhas c LEFT JOIN mkt_gastos g ON g.campanha_id = c.id AND g.owner_id = c.owner_id
    WHERE c.owner_id = $1 GROUP BY c.id ORDER BY c.ativa DESC, c.nome`, [oid]);
  res.json(rows.map((c) => ({
    id: c.id, nome: c.nome, canal: c.canal, canal_nome: ehCanal(c.canal) ? CANAIS[c.canal as Canal].nome : c.canal,
    utm_campaign: c.utm_campaign, ativa: c.ativa, total_centavos: cent(c.total), ultimo_gasto: c.ultimo,
  })));
});

router.post("/marketing/campanhas", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const lido = lerCampanha((req.body ?? {}) as Record<string, unknown>);
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  try {
    const [c] = await db.insert(mktCampanhasTable).values({ ownerId: oid, ...lido.valor, criadoPor: quem(req) }).returning();
    await auditar(oid, req, "MKT_CAMPANHA_CRIADA", `Campanha criada: ${c!.nome} (${CANAIS[lido.valor.canal].nome}, utm_campaign=${c!.utmCampaign}).`);
    res.status(201).json(campanhaParaTela(c!));
  } catch (err) {
    if (ehDuplicado(err)) { res.status(409).json({ error: `Já existe uma campanha com a utm_campaign "${lido.valor.utmCampaign}".` }); return; }
    throw err;
  }
});

router.put("/marketing/campanhas/:id", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = Number(req.params.id);
  const [atual] = await db.select().from(mktCampanhasTable).where(and(eq(mktCampanhasTable.id, id), eq(mktCampanhasTable.ownerId, oid)));
  if (!atual) { res.status(404).json({ error: "Campanha não encontrada." }); return; }
  const lido = lerCampanha((req.body ?? {}) as Record<string, unknown>, { nome: atual.nome, canal: atual.canal as Canal, utmCampaign: atual.utmCampaign, ativa: atual.ativa });
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  try {
    const [c] = await db.update(mktCampanhasTable).set(lido.valor).where(and(eq(mktCampanhasTable.id, id), eq(mktCampanhasTable.ownerId, oid))).returning();
    await auditar(oid, req, "MKT_CAMPANHA_ALTERADA", `Campanha alterada: ${c!.nome} (utm_campaign=${c!.utmCampaign}${c!.ativa ? "" : ", pausada"}).`);
    res.json(campanhaParaTela(c!));
  } catch (err) {
    if (ehDuplicado(err)) { res.status(409).json({ error: `Já existe outra campanha com a utm_campaign "${lido.valor.utmCampaign}".` }); return; }
    throw err;
  }
});

router.delete("/marketing/campanhas/:id", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = Number(req.params.id);
  const r = await db.transaction(async (tx) => {
    const [c] = await tx.select().from(mktCampanhasTable).where(and(eq(mktCampanhasTable.id, id), eq(mktCampanhasTable.ownerId, oid))).for("update");
    if (!c) return null;
    const g = await tx.delete(mktGastosTable).where(and(eq(mktGastosTable.campanhaId, id), eq(mktGastosTable.ownerId, oid))).returning({ id: mktGastosTable.id });
    await tx.delete(mktCampanhasTable).where(and(eq(mktCampanhasTable.id, id), eq(mktCampanhasTable.ownerId, oid)));
    await tx.insert(auditLogsTable).values({ ownerId: oid, operador: operador(req), evento: "MKT_CAMPANHA_EXCLUIDA", detalhes: `Campanha excluída: ${c.nome}, com ${g.length} gasto(s) lançado(s). Os leads dela continuam com a utm_campaign ${c.utmCampaign}.` });
    return { gastos: g.length };
  });
  if (!r) { res.status(404).json({ error: "Campanha não encontrada." }); return; }
  res.json({ excluida: true, gastos_removidos: r.gastos });
});

// ── O gasto lançado à mão ───────────────────────────────────────────────────
router.get("/marketing/gastos", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = Number(req.query.campanha_id);
  const G = mktGastosTable;
  const rs = await db.select().from(G).where(and(eq(G.ownerId, oid), ...(Number.isSafeInteger(id) && id > 0 ? [eq(G.campanhaId, id)] : []))).orderBy(desc(G.data), desc(G.id)).limit(200);
  res.json(rs.map((g) => ({ id: g.id, campanha_id: g.campanhaId, data: g.data, valor_centavos: cent(g.valor), origem: g.origem, por: g.criadoPorNome })));
});

router.post("/marketing/gastos", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const lido = lerGasto((req.body ?? {}) as Record<string, unknown>, hojeEmBrasilia());
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  const [c] = await db.select().from(mktCampanhasTable).where(and(eq(mktCampanhasTable.id, lido.valor.campanhaId), eq(mktCampanhasTable.ownerId, oid)));
  if (!c) { res.status(404).json({ error: "Campanha não encontrada." }); return; }
  const [g] = await db.insert(mktGastosTable).values({
    ownerId: oid, campanhaId: c.id, data: lido.valor.data, valor: decimalDoBanco(lido.valor.centavos)!, origem: "manual", criadoPor: quem(req), criadoPorNome: operador(req),
  }).returning();
  await auditar(oid, req, "MKT_GASTO_LANCADO", `Gasto lançado em ${c.nome}: ${reais(lido.valor.centavos)} em ${dataBr(lido.valor.data)}.`);
  res.status(201).json({ id: g!.id, campanha_id: c.id, data: g!.data, valor_centavos: lido.valor.centavos, origem: "manual" });
});

router.delete("/marketing/gastos/:id", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const id = Number(req.params.id);
  const [g] = await db.delete(mktGastosTable).where(and(eq(mktGastosTable.id, id), eq(mktGastosTable.ownerId, oid))).returning();
  if (!g) { res.status(404).json({ error: "Gasto não encontrado." }); return; }
  await auditar(oid, req, "MKT_GASTO_EXCLUIDO", `Gasto excluído: ${reais(cent(g.valor))} em ${dataBr(g.data)} (campanha ${g.campanhaId}).`);
  res.json({ excluido: true });
});

// ── Importar o CSV do Google Ads / Meta Ads ─────────────────────────────────
type Plano = { nome: string; utm: string; existente: MktCampanha | null; linhas: number; centavos: number; de: string; ate: string };
async function planoDaImportacao(oid: number, b: Record<string, unknown>) {
  const dataPadrao = typeof b.data_padrao === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.data_padrao) ? b.data_padrao : null;
  const lido = lerCsvDeAnuncios(String(b.csv ?? ""), dataPadrao);
  if (!lido.ok) return { erro: lido.erro } as const;
  const canal: Canal = ehCanal(b.canal) ? b.canal : lido.valor.canalProvavel ?? "outro";
  const existentes = await db.select().from(mktCampanhasTable).where(eq(mktCampanhasTable.ownerId, oid));
  const porNome = new Map<string, Plano>();
  for (const l of lido.valor.linhas) {
    let p = porNome.get(l.campanha);
    if (!p) {
      const utm = slugUtm(l.campanha) || "campanha";
      const ex = existentes.find((c) => c.nome.toLowerCase() === l.campanha.toLowerCase() || c.utmCampaign === utm) ?? null;
      p = { nome: l.campanha, utm: ex?.utmCampaign ?? utm, existente: ex, linhas: 0, centavos: 0, de: l.data, ate: l.data };
      porNome.set(l.campanha, p);
    }
    p.linhas++; p.centavos += l.centavos;
    if (l.data < p.de) p.de = l.data;
    if (l.data > p.ate) p.ate = l.data;
  }
  return { canal, lido: lido.valor, planos: [...porNome.values()] } as const;
}

router.post("/marketing/importar/previa", async (req, res): Promise<void> => {
  const plano = await planoDaImportacao(ownerId(req), (req.body ?? {}) as Record<string, unknown>);
  if ("erro" in plano) { res.status(400).json({ error: plano.erro }); return; }
  res.json({
    canal: plano.canal, canal_nome: CANAIS[plano.canal].nome, colunas: plano.lido.colunas, ignoradas: plano.lido.ignoradas,
    linhas: plano.lido.linhas.length, total_centavos: plano.planos.reduce((s, p) => s + p.centavos, 0),
    campanhas: plano.planos.map((p) => ({ nome: p.nome, utm_campaign: p.utm, nova: !p.existente, linhas: p.linhas, centavos: p.centavos, de: p.de, ate: p.ate })),
  });
});

router.post("/marketing/importar", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const plano = await planoDaImportacao(oid, (req.body ?? {}) as Record<string, unknown>);
  if ("erro" in plano) { res.status(400).json({ error: plano.erro }); return; }
  if (!plano.lido.linhas.length) { res.status(400).json({ error: "Nenhuma linha com campanha, dia e valor no arquivo." }); return; }
  const r = await db.transaction(async (tx) => {
    const ids = new Map<string, number>();
    let novas = 0;
    for (const p of plano.planos) {
      if (p.existente) { ids.set(p.nome, p.existente.id); continue; }
      // Outra campanha pode já ter esta utm (criada entre a prévia e agora): usa ela.
      const [ja] = await tx.select().from(mktCampanhasTable).where(and(eq(mktCampanhasTable.ownerId, oid), eq(mktCampanhasTable.utmCampaign, p.utm)));
      if (ja) { ids.set(p.nome, ja.id); continue; }
      const [c] = await tx.insert(mktCampanhasTable).values({ ownerId: oid, nome: p.nome, canal: plano.canal, utmCampaign: p.utm, criadoPor: quem(req) }).returning();
      ids.set(p.nome, c!.id); novas++;
    }
    let gravadas = 0;
    for (const l of plano.lido.linhas) {
      const campanhaId = ids.get(l.campanha)!;
      // O mesmo dia da mesma campanha reimportado SUBSTITUI o valor (o relatório foi atualizado), não soma.
      await tx.execute(sql`INSERT INTO mkt_gastos (owner_id, campanha_id, data, valor, origem, chave, criado_por, criado_por_nome)
        VALUES (${oid}, ${campanhaId}, ${l.data}::date, ${decimalDoBanco(l.centavos)}::numeric, 'csv', ${`csv:${campanhaId}:${l.data}`}, ${quem(req)}, ${operador(req)})
        ON CONFLICT (owner_id, chave) WHERE chave IS NOT NULL DO UPDATE SET valor = EXCLUDED.valor, criado_por = EXCLUDED.criado_por, criado_por_nome = EXCLUDED.criado_por_nome`);
      gravadas++;
    }
    const total = plano.planos.reduce((s, p) => s + p.centavos, 0);
    await tx.insert(auditLogsTable).values({ ownerId: oid, operador: operador(req), evento: "MKT_IMPORTACAO",
      detalhes: `Gastos importados do ${CANAIS[plano.canal].nome}: ${gravadas} dia(s) de ${plano.planos.length} campanha(s), ${reais(total)} (${novas} campanha(s) nova(s)).` });
    return { gravadas, novas, total };
  });
  res.json({ dias: r.gravadas, campanhas: plano.planos.length, campanhas_novas: r.novas, total_centavos: r.total, ignoradas: plano.lido.ignoradas });
});

// ── A captura do site (a chave e o script) ──────────────────────────────────
function origemPublica(req: Request): string {
  const proto = String(req.headers["x-forwarded-proto"] ?? req.protocol ?? "https").split(",")[0]!.trim();
  return `${proto === "http" && !/^(localhost|127\.)/.test(req.get("host") ?? "") ? "https" : proto}://${req.get("host")}`;
}
async function chaveDaCaptura(oid: number, nova: boolean): Promise<string> {
  const [s] = await db.select({ id: settingsTable.id, chave: settingsTable.capturaChave }).from(settingsTable).where(eq(settingsTable.ownerId, oid)).orderBy(desc(settingsTable.id)).limit(1);
  if (s?.chave && !nova) return s.chave;
  const chave = `cap_${randomBytes(18).toString("base64url")}`;
  if (s) await db.update(settingsTable).set({ capturaChave: chave }).where(eq(settingsTable.id, s.id));
  else await db.insert(settingsTable).values({ ownerId: oid, capturaChave: chave });
  return chave;
}
// Issue #35: a chave não volta inteira ao navegador na leitura (a Política de Privacidade promete isso):
// a tela mostra a máscara, e o código completo sai só pelo "copiar", que fica auditado.
export function mascararChave(chave: string): string {
  return chave.length <= 10 ? "••••" : `${chave.slice(0, 6)}••••••${chave.slice(-4)}`;
}
router.get("/marketing/captura", async (req, res): Promise<void> => {
  const chave = await chaveDaCaptura(ownerId(req), false);
  const base = origemPublica(req);
  res.setHeader("Cache-Control", "no-store");
  res.json({ chave: null, chave_mascarada: mascararChave(chave), script: `${base}/api/captura.js`, endpoint: `${base}/api/captura/leads` });
});
router.post("/marketing/captura/revelar", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const chave = await chaveDaCaptura(oid, false);
  await auditar(oid, req, "MKT_CAPTURA_REVELADA", "Código da captura de leads do site copiado (a chave completa foi mostrada).");
  const base = origemPublica(req);
  res.setHeader("Cache-Control", "no-store");
  res.json({ chave, chave_mascarada: mascararChave(chave), script: `${base}/api/captura.js`, endpoint: `${base}/api/captura/leads` });
});
router.post("/marketing/captura/nova-chave", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const chave = await chaveDaCaptura(oid, true);
  await auditar(oid, req, "MKT_CAPTURA_NOVA_CHAVE", "Chave da captura de leads do site trocada: a anterior parou de funcionar.");
  const base = origemPublica(req);
  res.json({ chave: null, chave_mascarada: mascararChave(chave), script: `${base}/api/captura.js`, endpoint: `${base}/api/captura/leads` });
});

export default router;
