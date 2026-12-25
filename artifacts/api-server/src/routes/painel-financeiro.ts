// O painel do período (melhorias-71), em Financeiro › Relatórios: os números de Hoje, Esta semana, Este mês, Este ano
// ou de datas escolhidas, comparados com o trecho anterior; as entradas e saídas por hora, dia ou mês; a divisão pelos
// pilares do CFO Virtual; o extrato; a exportação para o contador (CSV ou PDF, registrada na trilha com código de
// verificação, como a do mês) e o resumo falado do JOE (a IA escreve com os números do servidor e gasta os créditos de
// IA da empresa; sem IA, o resumo sai das próprias contas, de graça). As contas estão em lib/painel-regras.ts.
import { Router, type IRouter, type Request } from "express";
import { desc, eq } from "drizzle-orm";
import { db, pool, auditLogsTable, settingsTable, companiesTable } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { soQuemOperaOFinanceiro } from "../lib/portas-da-gestao";
import { hojeEmBrasilia } from "../lib/financeiro-regras";
import { lerDecimal } from "../lib/precificacao-regras";
import { configDoBanco, type ConfigCfo } from "../lib/cfo-regras";
import {
  resolverPeriodo, montarPainel, filtrarExtrato, lerFiltro, csvDoPainel, descreverPeriodo, descricaoDoFiltro, lerPergunta,
  montarPedidoDoBriefing, limparFala, resumoPorRegras, lerRegime, SISTEMA_BRIEFING, SOMAS_ZERADAS,
  type Periodo, type Somas, type Painel, type LancamentoDoPainel, type Regime,
} from "../lib/painel-regras";
import { getModel, geminiUserError } from "../lib/gemini";
import { registrarNaTrilha } from "../lib/trilha";
import { codigoDoSelo } from "../lib/trilha-regras";
import { dataHoraBr } from "../lib/relatorios-regras";
import { NOME_DO_PAPEL } from "../lib/permissoes";

const router: IRouter = Router();
// Quem opera o Financeiro (a gestão e o Diretor Financeiro), como o resto do Hub.
router.use("/financeiro/painel", soQuemOperaOFinanceiro);

/** O extrato na tela: os mais recentes (a busca e as páginas são da tela); a exportação leva até o teto. */
const LINHAS_NA_TELA = 2000;
const LINHAS_NA_EXPORTACAO = 50_000;
/** O PDF imprime até tantas linhas do extrato (o CSV leva todas). */
const LINHAS_NO_PDF = 5000;

const cent = (v: unknown): number => (v === null || v === undefined ? 0 : (lerDecimal(String(v), 2) ?? 0));
const operador = (req: Request): string => req.user?.name ?? "Gestão";

async function lerConfig(oid: number): Promise<ConfigCfo> {
  const [s] = await db.select({ c: settingsTable.finCfo }).from(settingsTable).where(eq(settingsTable.ownerId, oid)).orderBy(desc(settingsTable.id)).limit(1);
  return configDoBanco(s?.c ?? null);
}
async function nomeDaEmpresa(oid: number): Promise<string> {
  return db.select({ nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, oid)).limit(1).then((r) => r[0]?.nome ?? "").catch(() => "");
}

// O que entra num intervalo: no Caixa, o liquidado dentro dele (como a DRE); na Previsão, mais o pendente que vence nele.
const NO_INTERVALO = (regime: Regime, de: string, ate: string, p = "") => regime === "previsao"
  ? `((${p}status = 'liquidado' AND ${p}liquidado_em BETWEEN ${de}::date AND ${ate}::date) OR (${p}status = 'pendente' AND ${p}vencimento BETWEEN ${de}::date AND ${ate}::date))`
  : `${p}status = 'liquidado' AND ${p}liquidado_em BETWEEN ${de}::date AND ${ate}::date`;
// As somas de um intervalo, como a DRE: receitas, repasses de split, taxas e as outras despesas.
const SOMAS = (regime: Regime, de: string, ate: string) => `(SELECT row_to_json(s) FROM (SELECT
    COALESCE(SUM(valor) FILTER (WHERE tipo = 'receita'), 0)::text AS bruta,
    COUNT(*) FILTER (WHERE tipo = 'receita')::int AS bruta_n,
    COALESCE(SUM(valor) FILTER (WHERE tipo = 'despesa' AND origem = 'split'), 0)::text AS repasses,
    COALESCE(SUM(taxa) FILTER (WHERE tipo = 'despesa' AND origem = 'split'), 0)::text AS repasses_taxa,
    COUNT(*) FILTER (WHERE tipo = 'despesa' AND origem = 'split')::int AS repasses_n,
    COALESCE(SUM(taxa) FILTER (WHERE tipo = 'despesa'), 0)::text AS taxas,
    COALESCE(SUM(valor) FILTER (WHERE tipo = 'despesa' AND origem <> 'split'), 0)::text AS despesas,
    COUNT(*) FILTER (WHERE tipo = 'despesa' AND origem <> 'split')::int AS despesas_n
  FROM fin_lancamentos WHERE owner_id = $1 AND ${NO_INTERVALO(regime, de, ate)}) s)`;

// $1 empresa · $2..$3 o período · $4..$5 o anterior · $6 hoje
const SQL_DO_PAINEL = (regime: Regime) => `
SELECT
  ${SOMAS(regime, "$2", "$3")} AS atual,
  ${SOMAS(regime, "$4", "$5")} AS anterior,
  COALESCE((SELECT json_agg(c) FROM (
     SELECT categoria, SUM(valor + taxa)::text AS valor, COUNT(*)::int AS n FROM fin_lancamentos
      WHERE owner_id = $1 AND tipo = 'despesa' AND origem <> 'split' AND ${NO_INTERVALO(regime, "$2", "$3")}
      GROUP BY categoria) c), '[]'::json) AS categorias,
  (SELECT row_to_json(p) FROM (SELECT
     COALESCE(SUM(valor + taxa) FILTER (WHERE tipo = 'despesa'), 0)::text AS a_pagar, COUNT(*) FILTER (WHERE tipo = 'despesa')::int AS a_pagar_n,
     COALESCE(SUM(valor) FILTER (WHERE tipo = 'receita'), 0)::text AS a_receber, COUNT(*) FILTER (WHERE tipo = 'receita')::int AS a_receber_n,
     COUNT(*) FILTER (WHERE vencimento < $6::date)::int AS vencidos_n
   FROM fin_lancamentos WHERE owner_id = $1 AND status = 'pendente' AND vencimento BETWEEN $2::date AND $3::date) p) AS pendentes,
  (SELECT row_to_json(i) FROM (SELECT COALESCE(SUM(tokens), 0)::text AS tokens, COALESCE(SUM(chamadas), 0)::int AS chamadas FROM ia_consumo_empresa
     WHERE owner_id = $1 AND dia BETWEEN to_char($2::date, 'YYYY-MM-DD') AND to_char($3::date, 'YYYY-MM-DD')) i) AS ia,
  (SELECT COALESCE(SUM(tokens), 0)::text FROM ia_consumo_empresa
     WHERE owner_id = $1 AND dia BETWEEN to_char($4::date, 'YYYY-MM-DD') AND to_char($5::date, 'YYYY-MM-DD')) AS ia_anterior,
  (SELECT row_to_json(r) FROM (SELECT COALESCE(SUM(valor_centavos), 0)::text AS valor, COUNT(*)::int AS n FROM ia_recargas
     WHERE owner_id = $1 AND status = 'paga' AND (pago_em AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN $2::date AND $3::date) r) AS recargas`;

// O gráfico: a chave de cada ponto. Por hora, a hora em que o pagamento foi registrado no JOE (no mesmo dia); um
// lançamento registrado em outro dia com a data de hoje fica em "Sem hora" (-1).
const CHAVE_DO_PONTO = {
  hora: `CASE WHEN status = 'liquidado' AND (updated_at AT TIME ZONE 'America/Sao_Paulo')::date = liquidado_em THEN EXTRACT(HOUR FROM updated_at AT TIME ZONE 'America/Sao_Paulo')::int ELSE -1 END::text`,
  dia: `to_char(COALESCE(liquidado_em, vencimento), 'YYYY-MM-DD')`,
  mes: `to_char(COALESCE(liquidado_em, vencimento), 'YYYY-MM')`,
} as const;
const SQL_DA_SERIE = (agrupar: keyof typeof CHAVE_DO_PONTO, regime: Regime) => `
SELECT ${CHAVE_DO_PONTO[agrupar]} AS k,
       COALESCE(SUM(valor) FILTER (WHERE tipo = 'receita'), 0)::text AS entradas,
       COALESCE(SUM(valor + taxa) FILTER (WHERE tipo = 'despesa'), 0)::text AS saidas
  FROM fin_lancamentos WHERE owner_id = $1 AND ${NO_INTERVALO(regime, "$2", "$3")}
 GROUP BY 1`;

// O extrato: o que foi liquidado no período e o que está pendente com vencimento nele.
const SQL_DO_EXTRATO = `
SELECT l.id, l.tipo, l.origem, l.descricao, l.categoria, l.valor::text AS valor, l.taxa::text AS taxa,
       to_char(l.vencimento, 'YYYY-MM-DD') AS vencimento, l.status, to_char(l.liquidado_em, 'YYYY-MM-DD') AS liquidado_em,
       l.liquidado_por_nome AS por, r.nome AS recebedor
  FROM fin_lancamentos l LEFT JOIN fin_recebedores r ON r.id = l.recebedor_id AND r.owner_id = l.owner_id
 WHERE l.owner_id = $1
   AND ((l.status = 'liquidado' AND l.liquidado_em BETWEEN $2::date AND $3::date) OR (l.status = 'pendente' AND l.vencimento BETWEEN $2::date AND $3::date))
 ORDER BY COALESCE(l.liquidado_em, l.vencimento) DESC, l.id DESC
 LIMIT $4`;

type SomasDoBanco = { bruta: string; bruta_n: number; repasses: string; repasses_taxa: string; repasses_n: number; taxas: string; despesas: string; despesas_n: number } | null;
const somas = (s: SomasDoBanco): Somas => (s ? {
  bruta: cent(s.bruta), brutaN: s.bruta_n, repasses: cent(s.repasses), repassesTaxa: cent(s.repasses_taxa), repassesN: s.repasses_n,
  taxas: cent(s.taxas), despesas: cent(s.despesas), despesasN: s.despesas_n,
} : SOMAS_ZERADAS);

/** O painel do período, com até `linhas` lançamentos no extrato (0 = sem extrato, para o resumo falado). */
export async function calcularPainel(oid: number, p: Periodo, hoje: string, linhas: number, regime: Regime = "caixa"): Promise<{ painel: Painel; cfg: ConfigCfo }> {
  const [{ rows: [x] }, { rows: serie }, extrato, cfg] = await Promise.all([
    pool.query(SQL_DO_PAINEL(regime), [oid, p.de, p.ate, p.anterior.de, p.anterior.ate, hoje]),
    pool.query(SQL_DA_SERIE(p.agrupar, regime), [oid, p.de, p.ate]),
    linhas > 0 ? pool.query(SQL_DO_EXTRATO, [oid, p.de, p.ate, linhas + 1]).then((r) => r.rows) : Promise.resolve([]),
    lerConfig(oid),
  ]);
  const r = x as {
    atual: SomasDoBanco; anterior: SomasDoBanco; categorias: { categoria: string | null; valor: string; n: number }[];
    pendentes: { a_pagar: string; a_pagar_n: number; a_receber: string; a_receber_n: number; vencidos_n: number };
    ia: { tokens: string; chamadas: number }; ia_anterior: string; recargas: { valor: string; n: number };
  };
  const lancs = (extrato as Record<string, unknown>[]).slice(0, linhas).map((l): LancamentoDoPainel => ({
    id: Number(l.id), tipo: String(l.tipo), origem: String(l.origem), descricao: String(l.descricao ?? ""), categoria: (l.categoria as string | null) ?? null,
    valor: cent(l.valor), taxa: cent(l.taxa), vencimento: String(l.vencimento), status: String(l.status), liquidadoEm: (l.liquidado_em as string | null) ?? null,
    por: (l.por as string | null) ?? null, recebedor: (l.recebedor as string | null) ?? null,
  }));
  const painel = montarPainel({
    periodo: p, hoje, regime,
    atual: somas(r.atual), anterior: somas(r.anterior),
    categorias: r.categorias.map((c) => ({ categoria: c.categoria, centavos: cent(c.valor), n: c.n })),
    serie: (serie as { k: string; entradas: string; saidas: string }[]).map((s) => ({ k: s.k, entradas: cent(s.entradas), saidas: cent(s.saidas) })),
    ia: { tokens: Number(r.ia.tokens) || 0, chamadas: r.ia.chamadas, anterior: Number(r.ia_anterior) || 0, recargas: Number(r.recargas.valor) || 0, recargasN: r.recargas.n },
    pendentes: { aPagar: cent(r.pendentes.a_pagar), aPagarN: r.pendentes.a_pagar_n, aReceber: cent(r.pendentes.a_receber), aReceberN: r.pendentes.a_receber_n, vencidosN: r.pendentes.vencidos_n },
    lancamentos: lancs, truncado: extrato.length > linhas,
  }, cfg);
  return { painel, cfg };
}

router.get("/financeiro/painel", async (req, res): Promise<void> => {
  const hoje = hojeEmBrasilia();
  const regime = lerRegime(req.query.regime);
  const p = resolverPeriodo(req.query as Record<string, unknown>, hoje, regime);
  if (!p.ok) { res.status(400).json({ error: p.erro }); return; }
  const { painel, cfg } = await calcularPainel(ownerId(req), p.valor, hoje, LINHAS_NA_TELA, regime);
  // O que a tela precisa para o "Pilar do CFO" de cada categoria (sem outra ida ao servidor).
  res.json({ ...painel, cfo: { categorias: cfg.categorias, impostos_separados: cfg.impostos > 0 } });
});

// ── Exportar para o contador (CSV ou PDF), com o selo da trilha ──
router.post("/financeiro/painel/exportar", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const hoje = hojeEmBrasilia();
  const b = (req.body ?? {}) as Record<string, unknown>;
  const p = resolverPeriodo(b, hoje, lerRegime(b.regime));
  if (!p.ok) { res.status(400).json({ error: p.erro }); return; }
  const formato = b.formato === "csv" ? "csv" : b.formato === "pdf" ? "pdf" : null;
  if (!formato) { res.status(400).json({ error: "Escolha o formato: PDF ou CSV." }); return; }
  const filtro = lerFiltro(b);
  const regime = lerRegime(b.regime);
  const [{ painel }, empresa] = await Promise.all([calcularPainel(oid, p.valor, hoje, LINHAS_NA_EXPORTACAO, regime), nomeDaEmpresa(oid)]);
  if (painel.truncado) { res.status(400).json({ error: `O período tem mais de ${LINHAS_NA_EXPORTACAO.toLocaleString("pt-BR")} lançamentos: escolha um período menor.` }); return; }
  const linhas = filtrarExtrato(painel.extrato, filtro.busca, filtro.situacao);
  const T = painel.totais, oQue = descreverPeriodo(p.valor), filtroTxt = descricaoDoFiltro(filtro);
  const registro = await db.transaction(async (tx) => {
    await tx.insert(auditLogsTable).values({ ownerId: oid, operador: operador(req), evento: "FIN_RELATORIO_EXPORTADO", detalhes: `Relatório financeiro do período (${oQue}) exportado (${formato.toUpperCase()}).` });
    return registrarNaTrilha(tx, req, oid, {
      acao: "RELATORIO_EXPORTADO",
      descricao: `exportou o relatório do período ${oQue}${regime === "previsao" ? ", em previsão" : ""} (${formato.toUpperCase()})${filtroTxt ? `, com o filtro ${filtroTxt}` : ""}`,
      alvoTipo: "relatorio",
      depois: {
        periodo: { tipo: p.valor.tipo, de: p.valor.de, ate: p.valor.ate }, regime, formato, empresa: empresa || "Empresa", filtro: filtroTxt || null, linhas: linhas.length,
        totais: { receita_bruta: T.receita_bruta, repasses: T.repasses, taxas: T.taxas, despesas: T.despesas, resultado: T.resultado },
      },
    });
  });
  const papel = registro.userPapel && registro.userPapel in NOME_DO_PAPEL ? NOME_DO_PAPEL[registro.userPapel as keyof typeof NOME_DO_PAPEL] : null;
  const meta = { empresa: empresa || "Empresa", emitidoEm: registro.timestamp, emitidoPor: `${registro.userNome}${papel ? ` (${papel})` : ""}`, codigo: codigoDoSelo(registro.hash), seloSeq: registro.seq };
  const { extrato: _todas, ...resumo } = painel;
  res.json({
    relatorio: { ...resumo, descricao: oQue, filtro: filtroTxt || null },
    linhas: formato === "pdf" ? linhas.slice(0, LINHAS_NO_PDF) : [],
    linhas_total: linhas.length,
    meta: {
      empresa: meta.empresa, codigo: meta.codigo, seq: registro.seq, selo: registro.hash,
      emitido_em: registro.timestamp.toISOString(), emitido_em_texto: dataHoraBr(registro.timestamp), emitido_por: meta.emitidoPor,
    },
    csv: formato === "csv" ? csvDoPainel(painel, linhas, meta, filtro) : null,
  });
});

// ── O resumo falado do JOE (o texto; a voz é a do JOE, em /api/joe/tts) ──
router.post("/financeiro/painel/briefing", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const hoje = hojeEmBrasilia();
  const b = (req.body ?? {}) as Record<string, unknown>;
  const p = resolverPeriodo(b, hoje, lerRegime(b.regime));
  if (!p.ok) { res.status(400).json({ error: p.erro }); return; }
  const pg = lerPergunta(b.pergunta);
  if (!pg.ok) { res.status(400).json({ error: pg.erro }); return; }
  const pergunta = pg.valor;
  const [{ painel }, empresa] = await Promise.all([calcularPainel(oid, p.valor, hoje, 0, lerRegime(b.regime)), nomeDaEmpresa(oid)]);
  const periodo = { tipo: p.valor.tipo, de: p.valor.de, ate: p.valor.ate, rotulo: p.valor.rotulo };
  // Sem IA, o resumo sai das contas (grátis); a pergunta precisa da IA.
  const pelasContas = (aviso: string | null) => res.json({ texto: resumoPorRegras(painel), fonte: "regras", aviso, periodo });
  // Nada pago nem recebido e sem pergunta: as contas já dizem tudo, sem gastar crédito de IA.
  const T = painel.totais;
  if (!pergunta && !T.receitas_n && !T.repasses_n && !T.despesas_n) { pelasContas(null); return; }
  const model = getModel({ chaveOpenAi: req.iaChaveOpenAi, generationConfig: { temperature: 0.4 }, systemInstruction: SISTEMA_BRIEFING });
  if (!model) {
    if (pergunta) { res.status(503).json({ error: "Para responder perguntas, o JOE precisa da IA, que não está configurada no servidor." }); return; }
    pelasContas("A IA do JOE não está configurada: este resumo saiu das contas do período.");
    return;
  }
  try {
    const result = await model.generateContent(montarPedidoDoBriefing({ empresa, painel, pergunta }));
    const texto = limparFala(result.response.text());
    if (!texto) {
      if (pergunta) { res.status(502).json({ error: "O JOE não conseguiu responder agora. Tente de novo." }); return; }
      pelasContas("A IA não respondeu agora: este resumo saiu das contas do período.");
      return;
    }
    res.json({ texto, fonte: "ia", aviso: null, periodo });
  } catch (err) {
    req.log.warn({ msg: err instanceof Error ? err.message : String(err) }, "[painel] a IA do resumo falado falhou");
    const ge = geminiUserError(err, "O JOE não conseguiu responder agora. Tente de novo.");
    if (pergunta) { res.status(ge.status).json({ error: ge.error }); return; }
    pelasContas(ge.status === 402 ? `${ge.error} Este resumo saiu das contas do período, sem gastar créditos.` : "A IA não respondeu agora: este resumo saiu das contas do período.");
  }
});

export default router;
