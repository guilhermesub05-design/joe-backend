// O CFO Virtual (melhorias-68), no Financeiro de cada empresa: a receita real do mês dividida em quatro pilares (Lucro e
// retirada, Reserva de emergência, Operação e infraestrutura, Crescimento e marketing), o realizado de cada um pelas
// despesas pagas, o diagnóstico com o plano de ação (regras, grátis) e a "Análise do JOE" (a IA escreve por cima dos
// mesmos números e gasta créditos de IA só quando a pessoa pede). As contas estão em lib/cfo-regras.ts.
import { Router, type IRouter } from "express";
import { desc, eq } from "drizzle-orm";
import { db, pool, auditLogsTable, settingsTable, companiesTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { soQuemOperaOFinanceiro } from "../lib/portas-da-gestao";
import { hojeEmBrasilia, lerMes, mesDe, primeiroDia, ultimoDia, somarMeses, nomeDoMes, MAX_CATEGORIA } from "../lib/financeiro-regras";
import { lerDecimal, porcento, reais } from "../lib/precificacao-regras";
import { configDoBanco, lerConfigCfo, montarCfo, montarPedidoDoCfo, lerAnaliseDoCfo, SISTEMA_CFO, chaveDaCategoria, DESTINOS, CATEGORIAS_MAX, NOME_DO_PILAR, type ConfigCfo, type Destino } from "../lib/cfo-regras";
import { getModel, geminiUserError } from "../lib/gemini";

const router: IRouter = Router();
// Quem opera o Financeiro (a gestão e o Diretor Financeiro), como o resto do Hub.
router.use("/financeiro/cfo", soQuemOperaOFinanceiro);

const cent = (v: unknown): number => (v === null || v === undefined ? 0 : (lerDecimal(String(v), 2) ?? 0));

async function lerConfig(oid: number): Promise<ConfigCfo> {
  const [s] = await db.select({ c: settingsTable.finCfo }).from(settingsTable).where(eq(settingsTable.ownerId, oid)).orderBy(desc(settingsTable.id)).limit(1);
  return configDoBanco(s?.c ?? null);
}
const configParaTela = (c: ConfigCfo) => ({
  metas: c.metas, impostos: c.impostos, reserva_meses: c.reservaMeses, reserva_atual_centavos: c.reservaAtual,
  custo_fixo_centavos: c.custoFixo, excedente: c.excedente, categorias: c.categorias,
});

// O mês numa consulta só: o que entrou e o que foi repassado (como o Resumo), as despesas pagas por categoria (do mês e
// dos 3 anteriores, para o custo fixo automático) e o que está a receber vencido.
const SQL_DO_CFO = `
SELECT
  (SELECT row_to_json(r_mes) FROM (
     SELECT COALESCE(SUM(valor) FILTER (WHERE tipo = 'receita'), 0)::text AS bruta,
            COUNT(*) FILTER (WHERE tipo = 'receita')::int AS bruta_n,
            COALESCE(SUM(valor + taxa) FILTER (WHERE tipo = 'despesa' AND origem = 'split'), 0)::text AS repasses
       FROM fin_lancamentos
      WHERE owner_id = $1 AND status = 'liquidado' AND liquidado_em BETWEEN $2::date AND $3::date) r_mes) AS mes,
  COALESCE((SELECT json_agg(r_desp) FROM (
     SELECT to_char(liquidado_em, 'YYYY-MM') AS ym, categoria, SUM(valor + taxa)::text AS valor, COUNT(*)::int AS n
       FROM fin_lancamentos
      WHERE owner_id = $1 AND tipo = 'despesa' AND status = 'liquidado' AND origem <> 'split' AND liquidado_em BETWEEN $4::date AND $3::date
      GROUP BY 1, 2) r_desp), '[]'::json) AS despesas,
  (SELECT row_to_json(r_venc) FROM (
     SELECT COALESCE(SUM(valor), 0)::text AS valor, COUNT(*)::int AS n
       FROM fin_lancamentos
      WHERE owner_id = $1 AND tipo = 'receita' AND status = 'pendente' AND vencimento < $5::date) r_venc) AS vencido`;

type LinhaDoCfo = {
  mes: { bruta: string; bruta_n: number; repasses: string };
  despesas: { ym: string; categoria: string | null; valor: string; n: number }[];
  vencido: { valor: string; n: number };
};
async function calcular(oid: number, ym: string) {
  const anteriores = [somarMeses(ym, -3), somarMeses(ym, -2), somarMeses(ym, -1)];
  const [{ rows }, cfg] = await Promise.all([
    pool.query(SQL_DO_CFO, [oid, primeiroDia(ym), ultimoDia(ym), primeiroDia(anteriores[0]!), hojeEmBrasilia()]),
    lerConfig(oid),
  ]);
  const r = rows[0] as LinhaDoCfo;
  const c = montarCfo({
    mes: ym, anteriores, bruta: cent(r.mes.bruta), brutaN: r.mes.bruta_n, repasses: cent(r.mes.repasses),
    despesas: r.despesas.map((x) => ({ ym: x.ym, categoria: x.categoria, centavos: cent(x.valor), n: x.n })),
    receberVencido: { centavos: cent(r.vencido.valor), n: r.vencido.n },
  }, cfg);
  return { cfg, c };
}

router.get("/financeiro/cfo", async (req, res): Promise<void> => {
  const mesAtual = mesDe(hojeEmBrasilia());
  const m = lerMes(req.query.mes, mesAtual);
  if (!m.ok) { res.status(400).json({ error: m.erro }); return; }
  const { cfg, c } = await calcular(ownerId(req), m.valor);
  res.json({ mes: m.valor, mes_nome: nomeDoMes(m.valor), mes_atual: mesAtual, config: configParaTela(cfg), ...c });
});

router.put("/financeiro/cfo/config", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const lido = lerConfigCfo(req.body);
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  const n = lido.valor;
  await db.transaction(async (tx) => {
    const [s] = await tx.select({ id: settingsTable.id }).from(settingsTable).where(eq(settingsTable.ownerId, oid)).orderBy(desc(settingsTable.id)).limit(1).for("update");
    if (s) await tx.update(settingsTable).set({ finCfo: n }).where(eq(settingsTable.id, s.id));
    else await tx.insert(settingsTable).values({ ownerId: oid, finCfo: n });
    await tx.insert(auditLogsTable).values({
      ownerId: oid, operador: req.user?.name ?? "—", evento: "FIN_CFO_METAS",
      detalhes: `CFO Virtual: lucro ${porcento(n.metas.lucro)}, reserva ${porcento(n.metas.reserva)}, operação ${porcento(n.metas.operacao)}, crescimento ${porcento(n.metas.crescimento)}; `
        + `impostos ${porcento(n.impostos)}; reserva de ${n.reservaMeses} meses (guardado ${reais(n.reservaAtual)}); custo fixo ${n.custoFixo ? reais(n.custoFixo) : "automático"}.`,
    });
  });
  res.json({ config: configParaTela(n) });
});

// O pilar de UMA categoria (melhorias-71): o campo "Pilar do CFO" do formulário de lançamento grava só a escolha da
// categoria, sem mexer nas metas (a tabela de despesas do CFO Virtual passa a mostrá-la, e vale para os próximos meses).
router.get("/financeiro/cfo/categorias", async (req, res): Promise<void> => {
  const cfg = await lerConfig(ownerId(req));
  res.json({ categorias: cfg.categorias, impostos_separados: cfg.impostos > 0 });
});

router.put("/financeiro/cfo/categoria", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const b = (req.body ?? {}) as Record<string, unknown>;
  const categoria = String(b.categoria ?? "").replace(/\s+/g, " ").trim();
  const chave = chaveDaCategoria(categoria);
  if (!chave) { res.status(400).json({ error: "Escreva a categoria do lançamento para escolher o pilar dela." }); return; }
  if (categoria.length > MAX_CATEGORIA) { res.status(400).json({ error: `A categoria passa de ${MAX_CATEGORIA} caracteres.` }); return; }
  const destino = String(b.destino ?? "") as Destino;
  if (!(DESTINOS as readonly string[]).includes(destino)) { res.status(400).json({ error: "Pilar inválido." }); return; }
  const nome = destino === "impostos" ? "Impostos" : NOME_DO_PILAR[destino];
  const gravou = await db.transaction(async (tx) => {
    const [s] = await tx.select({ id: settingsTable.id, c: settingsTable.finCfo }).from(settingsTable).where(eq(settingsTable.ownerId, oid)).orderBy(desc(settingsTable.id)).limit(1).for("update");
    const cfg = configDoBanco(s?.c ?? null);
    if (cfg.categorias[chave] === destino) return true;
    if (!(chave in cfg.categorias) && Object.keys(cfg.categorias).length >= CATEGORIAS_MAX) return false;
    const n: ConfigCfo = { ...cfg, categorias: { ...cfg.categorias, [chave]: destino } };
    if (s) await tx.update(settingsTable).set({ finCfo: n }).where(eq(settingsTable.id, s.id));
    else await tx.insert(settingsTable).values({ ownerId: oid, finCfo: n });
    await tx.insert(auditLogsTable).values({ ownerId: oid, operador: req.user?.name ?? "—", evento: "FIN_CFO_CATEGORIA", detalhes: `CFO Virtual: a categoria “${categoria}” conta em ${nome}.` });
    return true;
  });
  if (!gravou) { res.status(400).json({ error: `O CFO Virtual guarda até ${CATEGORIAS_MAX} categorias escolhidas.` }); return; }
  res.json({ categoria, chave, destino, nome });
});

router.post("/financeiro/cfo/analise", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const m = lerMes(((req.body ?? {}) as Record<string, unknown>).mes, mesDe(hojeEmBrasilia()));
  if (!m.ok) { res.status(400).json({ error: m.erro }); return; }
  const model = getModel({ chaveOpenAi: req.iaChaveOpenAi, generationConfig: { responseMimeType: "application/json", temperature: 0.4 }, systemInstruction: SISTEMA_CFO });
  if (!model) { res.status(503).json({ error: "A IA do JOE não está configurada no servidor." }); return; }
  const [{ c }, empresa] = await Promise.all([
    calcular(oid, m.valor),
    db.select({ nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, oid)).limit(1).then((r) => r[0]?.nome ?? "").catch(() => ""),
  ]);
  if (c.receita.bruta <= 0 && !c.despesas.length) {
    res.status(400).json({ error: "Nada lançado neste mês: confirme os recebimentos e as despesas no Financeiro antes de pedir a análise." });
    return;
  }
  try {
    const result = await model.generateContent(montarPedidoDoCfo(nomeDoMes(m.valor), empresa, c));
    const a = lerAnaliseDoCfo(result.response.text());
    if (!a) { res.status(502).json({ error: "O JOE não conseguiu escrever a análise agora. Tente de novo." }); return; }
    res.json({ ...a, mes: m.valor, gerado_em: new Date().toISOString() });
  } catch (err) {
    req.log.warn({ msg: err instanceof Error ? err.message : String(err) }, "[cfo] a IA falhou");
    const ge = geminiUserError(err, "O JOE não conseguiu escrever a análise agora. Tente de novo.");
    res.status(ge.status).json({ error: ge.error });
  }
});

export default router;
