import { Router, type IRouter, type Request, type Response } from "express";
import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import { db, pool, auditLogsTable, settingsTable, companiesTable, finRecebedoresTable, finLancamentosTable, type FinRecebedor, type FinLancamento } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { soQuemOperaOFinanceiro } from "../lib/portas-da-gestao";
import { lerDecimal, lerPontos, decimalDoBanco } from "../lib/precificacao-regras";
import {
  reais, porcento, dataBr, hojeEmBrasilia, lerMes, mesDe, primeiroDia, ultimoDia, mesesAte, rotuloDoMes, nomeDoMes,
  lerRecebedor, formatarDocumento, formatarPix, formatarBanco, ehTipoPix, TIPOS_PIX,
  calcularSplit, mensagemDoSplit, lerParte, lerTaxa, linhaDaAuditoria, MAX_LINHAS_SPLIT,
  lerLancamento, lerDataDaLiquidacao, liquidacaoDoRepasse, lerSaldoInicial, lerData, lerId, situacao,
  lerChaveDeEnvio, limiteDoVencimento, MAX_DESCRICAO, MAX_CATEGORIA,
  type LinhaDoSplit, type ModoSplit, type QuemAbsorve, type TipoConta, type RecebedorLido,
} from "../lib/financeiro-regras";
import { registrarNaTrilha, type NovoRegistro, type Transacao } from "../lib/trilha";
import { codigoDoSelo } from "../lib/trilha-regras";
import { montarRelatorio, totaisDoRelatorio, relatorioCsv, dataHoraBr, type LancamentoDoRelatorio } from "../lib/relatorios-regras";
import { NOME_DO_PAPEL } from "../lib/permissoes";
import { carregarMetricas } from "../lib/metricas";

// ─────────────────────────────────────────────────────────────────────────────
// O Hub Financeiro: caixa, recebedores, split e contas a pagar e a receber
//
// Só a gestão (diretor, gestor, Master Admin) — e só quem tem o módulo
// "Financeiro" (exigeModulo) num plano que o inclui (exigeRecurso), conferidos
// em routes/index.ts antes de chegar aqui. Toda leitura e toda escrita levam o
// owner_id da requisição: um id de outra empresa no corpo ou na URL dá 404,
// nunca o dado de lá.
//
// A conta (centavos, split, taxas) mora em lib/financeiro-regras.ts — a mesma
// que a tela faz enquanto a pessoa digita. Aqui ela é refeita do zero com o
// que chegou: a tela não manda o resultado, manda o que foi digitado.
//
// Dinheiro sai em CENTAVOS inteiros (*_centavos): nada de 1995.0000001.
// ─────────────────────────────────────────────────────────────────────────────

const router: IRouter = Router();
router.use("/financeiro", soQuemOperaOFinanceiro);

const operador = (req: Request): string => req.user?.name ?? "Gestão";
const quem = (req: Request): number | null => req.user?.userId ?? null;
const cent = (v: string | null | undefined): number => (v === null || v === undefined ? 0 : (lerDecimal(v, 2) ?? 0));

/**
 * As duas auditorias de uma ação, na transação dela: o texto de sempre (o
 * registro da conta, em Integrações) e a linha encadeada da trilha financeira
 * (a Governança). Se qualquer uma falha, a transação inteira volta — a ação
 * não acontece sem o registro de quem fez.
 */
async function auditar(tx: Transacao, oid: number, req: Request, evento: string, detalhes: string, trilha: NovoRegistro): Promise<void> {
  await tx.insert(auditLogsTable).values({ ownerId: oid, operador: operador(req), evento, detalhes });
  await registrarNaTrilha(tx, req, oid, trilha);
}

// ── Os retratos que a trilha guarda (o antes e o depois) ────────────────────
function retratoDoLancamento(l: FinLancamento, rec?: FinRecebedor | null) {
  return {
    tipo: l.tipo, origem: l.origem, descricao: l.descricao, categoria: l.categoria ?? null,
    valor_centavos: cent(l.valor), taxa_centavos: cent(l.taxa), vencimento: l.vencimento,
    status: l.status, liquidado_em: l.liquidadoEm ?? null,
    recebedor: rec ? rec.nome : l.recebedorId ? `#${l.recebedorId}` : null,
  };
}
type ColunasDeRecebedor = Pick<FinRecebedor, "nome" | "razaoSocial" | "documento" | "documentoTipo" | "pixTipo" | "pixChave" | "banco" | "agencia" | "conta" | "contaTipo" | "repassePadrao">;
function retratoDoRecebedor(r: ColunasDeRecebedor & { ativo?: boolean }) {
  return {
    nome: r.nome, razao_social: r.razaoSocial ?? null,
    documento: `${r.documentoTipo.toUpperCase()} ${formatarDocumento(r.documento)}`,
    pix: r.pixTipo && r.pixChave && ehTipoPix(r.pixTipo) ? `${TIPOS_PIX[r.pixTipo]}: ${formatarPix(r.pixTipo, r.pixChave)}` : null,
    conta: r.banco && r.agencia && r.conta ? formatarBanco({ banco: r.banco, agencia: r.agencia, conta: r.conta, tipo: (r.contaTipo === "poupanca" || r.contaTipo === "pagamento" ? r.contaTipo : "corrente") as TipoConta }) : null,
    repasse_padrao_pontos: r.repassePadrao === null ? null : lerPontos(r.repassePadrao),
    ...(r.ativo === undefined ? {} : { ativo: r.ativo }),
  };
}
/** "a chave PIX e o repasse padrão": o que mudou num recebedor, para a frase da linha do tempo. */
function listaEmFrase(itens: string[]): string {
  return itens.length <= 1 ? (itens[0] ?? "") : `${itens.slice(0, -1).join(", ")} e ${itens[itens.length - 1]}`;
}

function idDaUrl(req: Request, res: Response): number | null {
  const id = lerId(req.params.id);
  if (id === null || Number.isNaN(id)) { res.status(400).json({ error: "ID inválido." }); return null; }
  return id;
}

// ── Como um recebedor sai para a tela ───────────────────────────────────────
function pixDo(r: FinRecebedor) {
  return r.pixTipo && r.pixChave && ehTipoPix(r.pixTipo)
    ? { tipo: r.pixTipo, rotulo: TIPOS_PIX[r.pixTipo], chave: r.pixChave, texto: formatarPix(r.pixTipo, r.pixChave) }
    : null;
}
function bancoDo(r: FinRecebedor) {
  if (!r.banco || !r.agencia || !r.conta) return null;
  const tipo = (r.contaTipo === "poupanca" || r.contaTipo === "pagamento" ? r.contaTipo : "corrente") as TipoConta;
  return { banco: r.banco, agencia: r.agencia, conta: r.conta, tipo, texto: formatarBanco({ banco: r.banco, agencia: r.agencia, conta: r.conta, tipo }) };
}
function recebedorParaTela(r: FinRecebedor, uso?: { lancamentos: number; pendentes: number }) {
  return {
    id: r.id, nome: r.nome, razao_social: r.razaoSocial,
    documento: r.documento, documento_tipo: r.documentoTipo, documento_texto: formatarDocumento(r.documento),
    pix: pixDo(r), banco: bancoDo(r),
    repasse_padrao_pontos: r.repassePadrao === null ? null : lerPontos(r.repassePadrao),
    pix_alterado_em: r.pixAlteradoEm, pix_alterado_por_nome: r.pixAlteradoPorNome,
    ativo: r.ativo,
    lancamentos: uso?.lancamentos ?? 0, pendentes: uso?.pendentes ?? 0,
  };
}
function recebedorResumo(r: FinRecebedor) {
  return {
    id: r.id, nome: r.nome, ativo: r.ativo, documento_texto: formatarDocumento(r.documento),
    pix: pixDo(r), banco: bancoDo(r), pix_alterado_em: r.pixAlteradoEm, pix_alterado_por_nome: r.pixAlteradoPorNome,
  };
}

// ── Como um lançamento sai para a tela ──────────────────────────────────────
type LinhaDoRetrato = {
  recebedor_id: number; nome: string; documento: string; modo: ModoSplit; parte: number;
  fatia: number; taxa: number; quem: QuemAbsorve; liquido: number; lancamento_id: number | null;
};
type Retrato = { versao: 1; total: number; linhas: LinhaDoRetrato[]; soma_liquido: number; soma_taxas: number; retido: number };

function lerRetrato(v: unknown): Retrato | null {
  if (!v || typeof v !== "object" || !Array.isArray((v as Retrato).linhas)) return null;
  return v as Retrato;
}

function lancamentoParaTela(l: FinLancamento, recs: Map<number, FinRecebedor>, hoje: string, parentes: Map<number, FinLancamento[]>, pais: Map<number, FinLancamento>) {
  const valor = cent(l.valor), taxa = cent(l.taxa);
  const rec = l.recebedorId ? recs.get(l.recebedorId) : undefined;
  const paiDeSplit = l.origem === "split" && l.tipo === "receita";
  const filhos = paiDeSplit ? (parentes.get(l.id) ?? []) : [];
  let split = null;
  if (paiDeSplit) {
    const r = lerRetrato(l.split);
    const saidas = filhos.reduce((s, f) => s + cent(f.valor) + cent(f.taxa), 0);
    split = {
      retido_centavos: valor - saidas,
      repasses_pendentes: filhos.filter((f) => f.status === "pendente").length,
      linhas: (r?.linhas ?? []).map((x) => {
        const f = filhos.find((y) => y.id === x.lancamento_id);
        return {
          nome: x.nome, modo: x.modo, parte: x.parte, fatia_centavos: x.fatia, quem: x.quem,
          taxa_centavos: f ? cent(f.taxa) : x.taxa, liquido_centavos: f ? cent(f.valor) : x.liquido,
          status: f?.status ?? "estornado", lancamento_id: x.lancamento_id,
        };
      }),
    };
  }
  const pai = l.recebimentoId ? pais.get(l.recebimentoId) : undefined;
  return {
    id: l.id, tipo: l.tipo, origem: l.origem, descricao: l.descricao, categoria: l.categoria,
    valor_centavos: valor, taxa_centavos: taxa, taxa_quem: l.taxaQuem, fatia_centavos: l.fatia === null ? null : cent(l.fatia),
    saida_centavos: l.tipo === "despesa" ? valor + taxa : null,
    vencimento: l.vencimento, status: l.status, situacao: situacao({ tipo: l.tipo as "receita" | "despesa", status: l.status, vencimento: l.vencimento }, hoje),
    liquidado_em: l.liquidadoEm, liquidado_por_nome: l.liquidadoPorNome,
    recebedor: rec ? recebedorResumo(rec) : null,
    recebimento: pai ? { id: pai.id, descricao: pai.descricao, valor_centavos: cent(pai.valor), recebido_em: pai.liquidadoEm } : null,
    split,
    criado_por_nome: l.criadoPorNome, created_at: l.createdAt,
    acoes: {
      liquidar: l.status === "pendente",
      desfazer: l.status === "liquidado" && !paiDeSplit,
      editar_valores: l.origem === "manual" && l.status === "pendente",
      excluir: l.origem === "manual" && l.status === "pendente",
      estornar: paiDeSplit && filhos.every((f) => f.status === "pendente"),
      ajustar_taxa: l.origem === "split" && l.tipo === "despesa" && l.status === "pendente" && l.fatia !== null,
    },
  };
}

/** Os recebedores da empresa (o diretório é pequeno: vem inteiro). */
async function recebedoresDa(oid: number): Promise<Map<number, FinRecebedor>> {
  const rs = await db.select().from(finRecebedoresTable).where(eq(finRecebedoresTable.ownerId, oid));
  return new Map(rs.map((r) => [r.id, r]));
}

/** Os parentes de uma lista: os repasses de cada recebimento com split e o recebimento de cada repasse. */
async function parentesDe(oid: number, ls: FinLancamento[]) {
  const pais = ls.filter((l) => l.origem === "split" && l.tipo === "receita").map((l) => l.id);
  const dosRepasses = [...new Set(ls.map((l) => l.recebimentoId).filter((x): x is number => x !== null))];
  const filhosPorPai = new Map<number, FinLancamento[]>(), paiPorId = new Map<number, FinLancamento>();
  if (!pais.length && !dosRepasses.length) return { filhosPorPai, paiPorId };
  const conds = [];
  if (pais.length) conds.push(inArray(finLancamentosTable.recebimentoId, pais));
  if (dosRepasses.length) conds.push(inArray(finLancamentosTable.id, dosRepasses));
  const rel = await db.select().from(finLancamentosTable).where(and(eq(finLancamentosTable.ownerId, oid), or(...conds)));
  for (const r of rel) {
    if (r.recebimentoId !== null) filhosPorPai.set(r.recebimentoId, [...(filhosPorPai.get(r.recebimentoId) ?? []), r]);
    if (dosRepasses.includes(r.id)) paiPorId.set(r.id, r);
  }
  return { filhosPorPai, paiPorId };
}

async function umLancamentoParaTela(oid: number, l: FinLancamento) {
  const [recs, { filhosPorPai, paiPorId }] = [await recebedoresDa(oid), await parentesDe(oid, [l])];
  return lancamentoParaTela(l, recs, hojeEmBrasilia(), filhosPorPai, paiPorId);
}

// ═════════════════════════════════════════════════════════════════════════════
// O RESUMO (Visão geral): KPIs do mês, o fluxo de caixa de 6 meses e a receita
// projetada pelos negócios ganhos no Kanban — numa consulta só.
// ═════════════════════════════════════════════════════════════════════════════
const SQL_DO_RESUMO = `
WITH cfg AS (
  SELECT fin_saldo_inicial::text AS saldo, to_char(fin_saldo_inicial_em, 'YYYY-MM-DD') AS saldo_em
  FROM settings WHERE owner_id = $1 ORDER BY id DESC LIMIT 1
),
l AS (SELECT * FROM fin_lancamentos WHERE owner_id = $1),
mes AS (
  SELECT
    COALESCE(SUM(valor) FILTER (WHERE tipo = 'receita' AND status = 'liquidado' AND liquidado_em BETWEEN $2::date AND $3::date), 0)::text AS receitas,
    COUNT(*) FILTER (WHERE tipo = 'receita' AND status = 'liquidado' AND liquidado_em BETWEEN $2::date AND $3::date)::int AS receitas_n,
    COALESCE(SUM(valor + taxa) FILTER (WHERE tipo = 'despesa' AND status = 'liquidado' AND liquidado_em BETWEEN $2::date AND $3::date), 0)::text AS despesas,
    COUNT(*) FILTER (WHERE tipo = 'despesa' AND status = 'liquidado' AND liquidado_em BETWEEN $2::date AND $3::date)::int AS despesas_n,
    COALESCE(SUM(taxa) FILTER (WHERE tipo = 'despesa' AND status = 'liquidado' AND liquidado_em BETWEEN $2::date AND $3::date), 0)::text AS taxas,
    COALESCE(SUM(valor + taxa) FILTER (WHERE tipo = 'despesa' AND origem = 'split' AND status = 'liquidado' AND liquidado_em BETWEEN $2::date AND $3::date), 0)::text AS repasses,
    COALESCE(SUM(valor) FILTER (WHERE tipo = 'receita' AND status = 'pendente' AND vencimento BETWEEN $2::date AND $3::date), 0)::text AS receitas_pendentes,
    COALESCE(SUM(valor + taxa) FILTER (WHERE tipo = 'despesa' AND status = 'pendente' AND vencimento BETWEEN $2::date AND $3::date), 0)::text AS despesas_pendentes,
    COUNT(*) FILTER (WHERE tipo = 'despesa' AND status = 'pendente')::int AS a_pagar_n,
    COALESCE(SUM(valor + taxa) FILTER (WHERE tipo = 'despesa' AND status = 'pendente'), 0)::text AS a_pagar,
    COUNT(*) FILTER (WHERE tipo = 'receita' AND status = 'pendente')::int AS a_receber_n,
    COALESCE(SUM(valor) FILTER (WHERE tipo = 'receita' AND status = 'pendente'), 0)::text AS a_receber,
    COUNT(*) FILTER (WHERE status = 'pendente' AND vencimento < $4::date)::int AS vencidos_n,
    COALESCE(SUM(CASE WHEN tipo = 'despesa' THEN valor + taxa ELSE valor END) FILTER (WHERE status = 'pendente' AND vencimento < $4::date), 0)::text AS vencidos,
    COALESCE(SUM(CASE WHEN tipo = 'receita' THEN valor ELSE -(valor + taxa) END)
      FILTER (WHERE status = 'liquidado' AND liquidado_em <= $5::date
              AND ((SELECT saldo_em FROM cfg) IS NULL OR liquidado_em >= (SELECT saldo_em FROM cfg)::date)), 0)::text AS movimento,
    COUNT(*)::int AS lancamentos_n
  FROM l
),
serie AS (
  SELECT to_char(liquidado_em, 'YYYY-MM') AS ym,
    COALESCE(SUM(valor) FILTER (WHERE tipo = 'receita'), 0)::text AS entradas,
    COALESCE(SUM(valor + taxa) FILTER (WHERE tipo = 'despesa'), 0)::text AS saidas
  FROM l WHERE status = 'liquidado' AND liquidado_em BETWEEN $6::date AND $3::date
  GROUP BY 1
),
ganhas AS (SELECT id FROM board_lists WHERE owner_id = $1 AND is_won),
negocios AS (
  SELECT to_char(closed_at AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM') AS ym, SUM(valor)::text AS valor, COUNT(*)::int AS n
  FROM leads
  WHERE owner_id = $1 AND closed_at IS NOT NULL
    AND closed_at >= ($6::date::timestamp AT TIME ZONE 'America/Sao_Paulo')
    AND closed_at < (($3::date + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo')
    AND (CASE WHEN EXISTS (SELECT 1 FROM ganhas) THEN list_id IN (SELECT id FROM ganhas) ELSE estagio = 'ganho' END)
  GROUP BY 1
)
-- Os apelidos (r_mes, r_serie...) não podem ter o nome de uma coluna: em
-- "json_agg(n) FROM negocios n" o Postgres entende a COLUNA n (a contagem).
SELECT (SELECT row_to_json(r_mes) FROM mes r_mes) AS mes,
       (SELECT count(*)::int FROM fin_recebedores WHERE owner_id = $1 AND ativo) AS recebedores_n,
       (SELECT row_to_json(r_cfg) FROM cfg r_cfg) AS cfg,
       COALESCE((SELECT json_agg(r_serie) FROM serie r_serie), '[]'::json) AS serie,
       COALESCE((SELECT json_agg(r_neg) FROM negocios r_neg), '[]'::json) AS negocios`;

router.get("/financeiro/resumo", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const hoje = hojeEmBrasilia();
  const mesAtual = mesDe(hoje);
  const m = lerMes(req.query.mes, mesAtual);
  if (!m.ok) { res.status(400).json({ error: m.erro }); return; }
  const ym = m.valor;
  const meses = mesesAte(ym, 6);
  // O saldo é o do fim do mês olhado; do mês corrente (ou de um futuro), o de hoje.
  const corte = ym >= mesAtual ? hoje : ultimoDia(ym);
  const { rows } = await pool.query(SQL_DO_RESUMO, [oid, primeiroDia(ym), ultimoDia(ym), hoje, corte, primeiroDia(meses[0]!)]);
  const r = rows[0] as { recebedores_n: number; mes: Record<string, string | number>; cfg: { saldo: string | null; saldo_em: string | null } | null; serie: { ym: string; entradas: string; saidas: string }[]; negocios: { ym: string; valor: string; n: number }[] };
  const k = r.mes;
  const c = (x: unknown) => cent(x as string);
  const saldoInicial = r.cfg?.saldo !== null && r.cfg?.saldo !== undefined ? c(r.cfg.saldo) : null;
  const saldoEm = r.cfg?.saldo_em ?? null;
  const antesDoSaldo = saldoEm !== null && corte < saldoEm;
  const receitas = c(k.receitas), despesas = c(k.despesas);
  const lucro = receitas - despesas;
  const serie = new Map(r.serie.map((s) => [s.ym, s]));
  const negocios = new Map(r.negocios.map((n) => [n.ym, n]));
  res.json({
    mes: ym, mes_nome: nomeDoMes(ym), mes_atual: mesAtual, hoje,
    saldo: {
      centavos: antesDoSaldo ? null : (saldoInicial ?? 0) + c(k.movimento),
      ate: corte, antes_do_saldo_inicial: antesDoSaldo,
      inicial_centavos: saldoInicial, inicial_em: saldoEm,
    },
    receitas: { centavos: receitas, n: k.receitas_n, pendentes_centavos: c(k.receitas_pendentes) },
    despesas: { centavos: despesas, n: k.despesas_n, pendentes_centavos: c(k.despesas_pendentes), taxas_centavos: c(k.taxas), repasses_centavos: c(k.repasses) },
    lucro: { centavos: lucro, margem_pontos: receitas > 0 ? Math.round((lucro * 10_000) / receitas) : null },
    abertos: {
      a_pagar: { n: k.a_pagar_n, centavos: c(k.a_pagar) },
      a_receber: { n: k.a_receber_n, centavos: c(k.a_receber) },
      vencidos: { n: k.vencidos_n, centavos: c(k.vencidos) },
    },
    lancamentos_n: k.lancamentos_n,
    recebedores_n: r.recebedores_n,
    serie: meses.map((x) => ({
      ym: x, rotulo: rotuloDoMes(x, ym),
      entradas_centavos: c(serie.get(x)?.entradas ?? "0"), saidas_centavos: c(serie.get(x)?.saidas ?? "0"),
      forecast_centavos: c(negocios.get(x)?.valor ?? "0"), forecast_n: negocios.get(x)?.n ?? 0,
    })),
    // Issue #35: as vendas fechadas do mês saem da fonte única do B1 (a mesma receita do Dashboard e do Ranking).
    forecast_mes: await (async () => {
      try {
        const [ano, mm] = ym.split("-").map(Number);
        const b = (await carregarMetricas(oid, { mes: { ano: ano!, mes0: mm! - 1 } })).bases.fechado_crm;
        return { centavos: Math.round(b.total * 100), n: b.n, base: b.rotulo };
      } catch { return { centavos: c(negocios.get(ym)?.valor ?? "0"), n: negocios.get(ym)?.n ?? 0, base: null }; }
    })(),
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// O SALDO INICIAL (o ponto de partida do caixa)
// ═════════════════════════════════════════════════════════════════════════════
router.put("/financeiro/saldo-inicial", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const b = (req.body ?? {}) as Record<string, unknown>;
  const lido = lerSaldoInicial(b.valor, b.data, hojeEmBrasilia());
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  const valores = { finSaldoInicial: lido.valor ? decimalDoBanco(lido.valor.valor) : null, finSaldoInicialEm: lido.valor?.data ?? null };
  await db.transaction(async (tx) => {
    const [s] = await tx.select({ id: settingsTable.id, saldo: settingsTable.finSaldoInicial, em: settingsTable.finSaldoInicialEm })
      .from(settingsTable).where(eq(settingsTable.ownerId, oid)).orderBy(desc(settingsTable.id)).limit(1).for("update");
    if (s) await tx.update(settingsTable).set(valores).where(eq(settingsTable.id, s.id));
    else await tx.insert(settingsTable).values({ ownerId: oid, ...valores });
    const antes = s && s.saldo !== null ? { valor_centavos: cent(s.saldo), data: s.em ?? null } : null;
    const depois = lido.valor ? { valor_centavos: lido.valor.valor, data: lido.valor.data } : null;
    await auditar(tx, oid, req, "FIN_SALDO_INICIAL", lido.valor
      ? `Saldo inicial do caixa: ${reais(lido.valor.valor)} em ${dataBr(lido.valor.data)}.`
      : "Saldo inicial do caixa removido: o caixa passa a contar só o que foi lançado no JOE.", {
      acao: "SALDO_INICIAL_ALTERADO",
      descricao: lido.valor ? `definiu o saldo inicial do caixa em ${reais(lido.valor.valor)} (${dataBr(lido.valor.data)})` : "removeu o saldo inicial do caixa",
      alvoTipo: "caixa", valorCentavos: lido.valor?.valor ?? null,
      alerta: antes !== null && (antes.valor_centavos !== depois?.valor_centavos || antes.data !== depois?.data),
      antes, depois,
    });
  });
  res.json({ inicial_centavos: lido.valor?.valor ?? null, inicial_em: lido.valor?.data ?? null });
});

// ═════════════════════════════════════════════════════════════════════════════
// RECEBEDORES (o diretório de fornecedores e parceiros)
// ═════════════════════════════════════════════════════════════════════════════
async function usoDosRecebedores(oid: number): Promise<Map<number, { lancamentos: number; pendentes: number }>> {
  const rs = await db.select({
    id: finLancamentosTable.recebedorId,
    n: sql<number>`count(*)::int`,
    p: sql<number>`(count(*) FILTER (WHERE ${finLancamentosTable.status} = 'pendente'))::int`,
  }).from(finLancamentosTable)
    .where(and(eq(finLancamentosTable.ownerId, oid), sql`${finLancamentosTable.recebedorId} IS NOT NULL`))
    .groupBy(finLancamentosTable.recebedorId);
  return new Map(rs.map((r) => [r.id as number, { lancamentos: Number(r.n), pendentes: Number(r.p) }]));
}

router.get("/financeiro/recebedores", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const [rs, uso] = [await db.select().from(finRecebedoresTable).where(eq(finRecebedoresTable.ownerId, oid)).orderBy(desc(finRecebedoresTable.ativo), asc(finRecebedoresTable.nome)), await usoDosRecebedores(oid)];
  res.json(rs.map((r) => recebedorParaTela(r, uso.get(r.id))));
});

function colunasDoRecebedor(v: RecebedorLido) {
  return {
    nome: v.nome, razaoSocial: v.razaoSocial,
    documento: v.documento.numero, documentoTipo: v.documento.tipo,
    pixTipo: v.pix?.tipo ?? null, pixChave: v.pix?.chave ?? null,
    banco: v.banco?.banco ?? null, agencia: v.banco?.agencia ?? null, conta: v.banco?.conta ?? null, contaTipo: v.banco?.tipo ?? null,
    repassePadrao: decimalDoBanco(v.repassePadrao),
  };
}
/** "CNPJ ···0181": o tipo e o fim da chave, para a auditoria dizer que trocou sem expor a chave. */
function pontaDaChave(tipo: string | null, chave: string | null): string {
  if (!tipo || !chave) return "nenhuma";
  return `${ehTipoPix(tipo) ? TIPOS_PIX[tipo] : tipo} ···${chave.slice(-4)}`;
}
function resumoDoRecebedor(v: RecebedorLido): string {
  const partes = [`${v.documento.tipo.toUpperCase()} ${formatarDocumento(v.documento.numero)}`];
  if (v.pix) partes.push(`PIX ${TIPOS_PIX[v.pix.tipo]}`);
  if (v.banco) partes.push("dados bancários");
  if (v.repassePadrao !== null) partes.push(`repasse padrão ${porcento(v.repassePadrao)}`);
  return partes.join(" · ");
}
const ehDuplicado = (err: unknown) => (err as { code?: string })?.code === "23505" || (err as { cause?: { code?: string } })?.cause?.code === "23505";

router.post("/financeiro/recebedores", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const lido = lerRecebedor((req.body ?? {}) as Record<string, unknown>);
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  const v = lido.valor;
  const [existe] = await db.select().from(finRecebedoresTable).where(and(eq(finRecebedoresTable.ownerId, oid), eq(finRecebedoresTable.documento, v.documento.numero)));
  if (existe?.ativo) {
    res.status(409).json({ error: `Já existe um recebedor com este ${v.documento.tipo.toUpperCase()}: ${existe.nome}.`, recebedor_id: existe.id });
    return;
  }
  if (existe) {
    // Arquivado com o mesmo documento: volta com os dados novos (os lançamentos antigos continuam ligados a ele).
    const r = await db.transaction(async (tx) => {
      const [r] = await tx.update(finRecebedoresTable).set({ ...colunasDoRecebedor(v), ativo: true, pixAlteradoEm: new Date(), pixAlteradoPorNome: operador(req) })
        .where(and(eq(finRecebedoresTable.id, existe.id), eq(finRecebedoresTable.ownerId, oid))).returning();
      const a = retratoDoRecebedor(existe), d = retratoDoRecebedor(r!);
      await auditar(tx, oid, req, "FIN_RECEBEDOR_REATIVADO", `Recebedor reativado: ${v.nome} (${resumoDoRecebedor(v)}).`, {
        acao: "FORNECEDOR_REATIVADO", descricao: `reativou o recebedor ${v.nome}, com os dados de pagamento digitados agora`,
        alvoTipo: "recebedor", alvoId: existe.id,
        alerta: a.pix !== d.pix || a.conta !== d.conta || a.documento !== d.documento,
        antes: a, depois: d,
      });
      return r!;
    });
    res.json({ ...recebedorParaTela(r), reativado: true });
    return;
  }
  try {
    const r = await db.transaction(async (tx) => {
      const [r] = await tx.insert(finRecebedoresTable).values({ ownerId: oid, ...colunasDoRecebedor(v), criadoPor: quem(req) }).returning();
      await auditar(tx, oid, req, "FIN_RECEBEDOR_ADICIONADO", `Recebedor cadastrado: ${v.nome} (${resumoDoRecebedor(v)}).`, {
        acao: "CADASTRO_FORNECEDOR", descricao: `cadastrou o recebedor ${v.nome} (${resumoDoRecebedor(v)})`,
        alvoTipo: "recebedor", alvoId: r!.id, depois: retratoDoRecebedor(r!),
      });
      return r!;
    });
    res.status(201).json(recebedorParaTela(r));
  } catch (err) {
    if (ehDuplicado(err)) { res.status(409).json({ error: `Já existe um recebedor com este ${v.documento.tipo.toUpperCase()}.` }); return; }
    throw err;
  }
});

router.put("/financeiro/recebedores/:id", async (req, res): Promise<void> => {
  const id = idDaUrl(req, res); if (id === null) return;
  const oid = ownerId(req);
  const [antes] = await db.select().from(finRecebedoresTable).where(and(eq(finRecebedoresTable.id, id), eq(finRecebedoresTable.ownerId, oid)));
  if (!antes) { res.status(404).json({ error: "Recebedor não encontrado." }); return; }
  const lido = lerRecebedor((req.body ?? {}) as Record<string, unknown>);
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  const v = lido.valor, col = colunasDoRecebedor(v);
  const mudou: string[] = [];
  if (col.nome !== antes.nome) mudou.push(`nome (${antes.nome} → ${col.nome})`);
  if (col.documento !== antes.documento) mudou.push(`documento (${formatarDocumento(antes.documento)} → ${formatarDocumento(col.documento)})`);
  const pixMudou = col.pixTipo !== antes.pixTipo || col.pixChave !== antes.pixChave;
  const contaMudou = col.banco !== antes.banco || col.agencia !== antes.agencia || col.conta !== antes.conta || col.contaTipo !== antes.contaTipo;
  if (pixMudou) mudou.push(`chave PIX (era ${pontaDaChave(antes.pixTipo, antes.pixChave)}, agora ${pontaDaChave(col.pixTipo, col.pixChave)})`);
  if (contaMudou) mudou.push("dados bancários");
  if ((col.razaoSocial ?? null) !== (antes.razaoSocial ?? null)) mudou.push("razão social");
  if (col.repassePadrao !== antes.repassePadrao) mudou.push(`repasse padrão (${antes.repassePadrao === null ? "—" : porcento(lerPontos(antes.repassePadrao) ?? 0)} → ${v.repassePadrao === null ? "—" : porcento(v.repassePadrao)})`);
  if (!mudou.length) { res.json(recebedorParaTela(antes, (await usoDosRecebedores(oid)).get(id))); return; }
  try {
    const oQue: string[] = [];
    if (pixMudou) oQue.push("a chave PIX");
    if (contaMudou) oQue.push("os dados bancários");
    if (col.documento !== antes.documento) oQue.push("o documento");
    if (col.repassePadrao !== antes.repassePadrao) oQue.push("o repasse padrão");
    if (col.nome !== antes.nome) oQue.push("o nome");
    if ((col.razaoSocial ?? null) !== (antes.razaoSocial ?? null)) oQue.push("a razão social");
    const r = await db.transaction(async (tx) => {
      const [r] = await tx.update(finRecebedoresTable).set({
        ...col,
        ...(pixMudou || contaMudou ? { pixAlteradoEm: new Date(), pixAlteradoPorNome: operador(req) } : {}),
      }).where(and(eq(finRecebedoresTable.id, id), eq(finRecebedoresTable.ownerId, oid))).returning();
      await auditar(tx, oid, req, "FIN_RECEBEDOR_ALTERADO", `Recebedor ${r!.nome} alterado: ${mudou.join("; ")}.`, {
        acao: "EDICAO_FORNECEDOR", descricao: `alterou ${listaEmFrase(oQue)} do recebedor ${antes.nome}`,
        alvoTipo: "recebedor", alvoId: id,
        // Para onde o dinheiro vai (PIX, conta, documento) e quanto vai (o repasse padrão): o que a Governança destaca.
        alerta: pixMudou || contaMudou || col.documento !== antes.documento || col.repassePadrao !== antes.repassePadrao,
        antes: retratoDoRecebedor(antes), depois: retratoDoRecebedor(r!),
      });
      return r!;
    });
    res.json(recebedorParaTela(r, (await usoDosRecebedores(oid)).get(id)));
  } catch (err) {
    if (ehDuplicado(err)) { res.status(409).json({ error: `Já existe outro recebedor com este ${v.documento.tipo.toUpperCase()}.` }); return; }
    throw err;
  }
});

router.delete("/financeiro/recebedores/:id", async (req, res): Promise<void> => {
  const id = idDaUrl(req, res); if (id === null) return;
  const oid = ownerId(req);
  const [r] = await db.select().from(finRecebedoresTable).where(and(eq(finRecebedoresTable.id, id), eq(finRecebedoresTable.ownerId, oid)));
  if (!r) { res.status(404).json({ error: "Recebedor não encontrado." }); return; }
  const uso = (await usoDosRecebedores(oid)).get(id);
  if (uso && uso.lancamentos > 0) {
    // Tem lançamentos: arquiva. Some do split e do cadastro de lançamentos, e o histórico continua dizendo para quem foi.
    await db.transaction(async (tx) => {
      await tx.update(finRecebedoresTable).set({ ativo: false }).where(and(eq(finRecebedoresTable.id, id), eq(finRecebedoresTable.ownerId, oid)));
      await auditar(tx, oid, req, "FIN_RECEBEDOR_ARQUIVADO", `Recebedor arquivado: ${r.nome} (tem ${uso.lancamentos} lançamento(s), que continuam ligados a ele).`, {
        acao: "FORNECEDOR_ARQUIVADO", descricao: `arquivou o recebedor ${r.nome} (${uso.lancamentos} lançamento(s) continuam ligados a ele)`,
        alvoTipo: "recebedor", alvoId: id, antes: { ativo: true }, depois: { ativo: false },
      });
    });
    res.json({ arquivado: true, lancamentos: uso.lancamentos, pendentes: uso.pendentes });
    return;
  }
  await db.transaction(async (tx) => {
    await tx.delete(finRecebedoresTable).where(and(eq(finRecebedoresTable.id, id), eq(finRecebedoresTable.ownerId, oid)));
    await auditar(tx, oid, req, "FIN_RECEBEDOR_REMOVIDO", `Recebedor removido: ${r.nome} (${r.documentoTipo.toUpperCase()} ${formatarDocumento(r.documento)}).`, {
      acao: "FORNECEDOR_EXCLUIDO", descricao: `excluiu o recebedor ${r.nome} (${r.documentoTipo.toUpperCase()} ${formatarDocumento(r.documento)})`,
      alvoTipo: "recebedor", alvoId: id, alerta: true, antes: retratoDoRecebedor(r),
    });
  });
  res.json({ excluido: true });
});

router.post("/financeiro/recebedores/:id/reativar", async (req, res): Promise<void> => {
  const id = idDaUrl(req, res); if (id === null) return;
  const oid = ownerId(req);
  const r = await db.transaction(async (tx) => {
    const [r] = await tx.update(finRecebedoresTable).set({ ativo: true }).where(and(eq(finRecebedoresTable.id, id), eq(finRecebedoresTable.ownerId, oid))).returning();
    if (!r) return null;
    await auditar(tx, oid, req, "FIN_RECEBEDOR_REATIVADO", `Recebedor reativado: ${r.nome}.`, {
      acao: "FORNECEDOR_REATIVADO", descricao: `reativou o recebedor ${r.nome}`,
      alvoTipo: "recebedor", alvoId: id, antes: { ativo: false }, depois: { ativo: true },
    });
    return r;
  });
  if (!r) { res.status(404).json({ error: "Recebedor não encontrado." }); return; }
  res.json(recebedorParaTela(r, (await usoDosRecebedores(oid)).get(id)));
});

// ═════════════════════════════════════════════════════════════════════════════
// LANÇAMENTOS (contas a pagar e a receber)
// ═════════════════════════════════════════════════════════════════════════════
const MAX_LISTA = 1000;

router.get("/financeiro/lancamentos", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const hoje = hojeEmBrasilia();
  const m = lerMes(req.query.mes, mesDe(hoje));
  if (!m.ok) { res.status(400).json({ error: m.erro }); return; }
  const ver = req.query.ver === "liquidados" || req.query.ver === "todos" ? req.query.ver : "pendentes";
  const L = finLancamentosTable;
  const pendentes = ver === "liquidados" ? [] : await db.select().from(L)
    .where(and(eq(L.ownerId, oid), eq(L.status, "pendente"))).orderBy(asc(L.vencimento), asc(L.id)).limit(MAX_LISTA);
  const liquidados = ver === "pendentes" ? [] : await db.select().from(L)
    .where(and(eq(L.ownerId, oid), eq(L.status, "liquidado"), sql`${L.liquidadoEm} BETWEEN ${primeiroDia(m.valor)}::date AND ${ultimoDia(m.valor)}::date`))
    .orderBy(desc(L.liquidadoEm), desc(L.id)).limit(MAX_LISTA);
  const todos = [...pendentes, ...liquidados];
  const recs = await recebedoresDa(oid);
  const { filhosPorPai, paiPorId } = await parentesDe(oid, todos);
  res.json({
    mes: m.valor, hoje, ver,
    lancamentos: todos.map((l) => lancamentoParaTela(l, recs, hoje, filhosPorPai, paiPorId)),
    truncado: pendentes.length === MAX_LISTA || liquidados.length === MAX_LISTA,
  });
});

async function recebedorDaEmpresa(oid: number, id: number | null): Promise<FinRecebedor | null | false> {
  if (id === null) return null;
  const [r] = await db.select().from(finRecebedoresTable).where(and(eq(finRecebedoresTable.id, id), eq(finRecebedoresTable.ownerId, oid)));
  return r ?? false;
}

/** O lançamento que já foi gravado com esta chave de envio (o mesmo cadastro reenviado). */
async function jaGravado(oid: number, chave: string | null): Promise<FinLancamento | null> {
  if (!chave) return null;
  const [l] = await db.select().from(finLancamentosTable).where(and(eq(finLancamentosTable.ownerId, oid), eq(finLancamentosTable.chave, chave)));
  return l ?? null;
}

router.post("/financeiro/lancamentos", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const hoje = hojeEmBrasilia();
  const b = (req.body ?? {}) as Record<string, unknown>;
  const chave = lerChaveDeEnvio(b.chave);
  if (!chave.ok) { res.status(400).json({ error: chave.erro }); return; }
  const repetido = await jaGravado(oid, chave.valor);
  if (repetido) { res.json({ ...(await umLancamentoParaTela(oid, repetido)), repetido: true }); return; }
  const lido = lerLancamento(b, hoje);
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  const v = lido.valor;
  const rec = await recebedorDaEmpresa(oid, v.recebedorId);
  if (rec === false || (rec && !rec.ativo)) { res.status(400).json({ error: "Recebedor não encontrado (ou arquivado)." }); return; }
  const oQue = v.tipo === "despesa" ? "Despesa" : "Receita";
  let l: FinLancamento | undefined;
  try {
    l = await db.transaction(async (tx) => {
      const [l] = await tx.insert(finLancamentosTable).values({
        ownerId: oid, tipo: v.tipo, origem: "manual", descricao: v.descricao, categoria: v.categoria,
        valor: decimalDoBanco(v.valor)!, taxa: "0", vencimento: v.vencimento,
        status: v.liquidadoEm ? "liquidado" : "pendente", liquidadoEm: v.liquidadoEm,
        liquidadoPor: v.liquidadoEm ? quem(req) : null, liquidadoPorNome: v.liquidadoEm ? operador(req) : null,
        recebedorId: rec ? rec.id : null, criadoPor: quem(req), criadoPorNome: operador(req), chave: chave.valor,
      }).returning();
      const de = rec ? ` (${rec.nome})` : "";
      await auditar(tx, oid, req, "FIN_LANCAMENTO_ADICIONADO",
        `${oQue} lançada: ${v.descricao} — ${reais(v.valor)}${rec ? ` (${rec.nome})` : ""}, vencimento ${dataBr(v.vencimento)}`
        + (v.liquidadoEm ? `, ${v.tipo === "despesa" ? "paga" : "recebida"} em ${dataBr(v.liquidadoEm)}.` : ", pendente."), v.liquidadoEm ? {
        acao: v.tipo === "despesa" ? "PAGAMENTO_CONTA" : "RECEBIMENTO_CONTA",
        descricao: `lançou já ${v.tipo === "despesa" ? "paga" : "recebida"} a ${v.tipo} “${v.descricao}”${de} — ${reais(v.valor)}, em ${dataBr(v.liquidadoEm)}`,
        alvoTipo: "lancamento", alvoId: l!.id, valorCentavos: v.valor, depois: retratoDoLancamento(l!, rec || null),
      } : {
        acao: "LANCAMENTO_CRIADO",
        descricao: `lançou a ${v.tipo} “${v.descricao}”${de} de ${reais(v.valor)}, vencimento ${dataBr(v.vencimento)}`,
        alvoTipo: "lancamento", alvoId: l!.id, valorCentavos: v.valor, depois: retratoDoLancamento(l!, rec || null),
      });
      return l!;
    });
  } catch (err) {
    // Dois envios iguais ao mesmo tempo: o segundo bate no índice único e devolve o primeiro.
    const outro = ehDuplicado(err) ? await jaGravado(oid, chave.valor) : null;
    if (outro) { res.json({ ...(await umLancamentoParaTela(oid, outro)), repetido: true }); return; }
    throw err;
  }
  res.status(201).json(await umLancamentoParaTela(oid, l!));
});

async function lancamentoDaEmpresa(oid: number, id: number): Promise<FinLancamento | null> {
  const [l] = await db.select().from(finLancamentosTable).where(and(eq(finLancamentosTable.id, id), eq(finLancamentosTable.ownerId, oid)));
  return l ?? null;
}

router.put("/financeiro/lancamentos/:id", async (req, res): Promise<void> => {
  const id = idDaUrl(req, res); if (id === null) return;
  const oid = ownerId(req);
  const hoje = hojeEmBrasilia();
  const antes = await lancamentoDaEmpresa(oid, id);
  if (!antes) { res.status(404).json({ error: "Lançamento não encontrado." }); return; }
  const b = (req.body ?? {}) as Record<string, unknown>;
  const livre = antes.origem === "manual" && antes.status === "pendente";
  const mudanca: Partial<typeof finLancamentosTable.$inferInsert> = {};
  const mudou: string[] = [];
  if (livre) {
    // Pendente e lançado na mão: tudo pode mudar. A leitura é a mesma do cadastro.
    const lido = lerLancamento({
      tipo: b.tipo ?? antes.tipo, descricao: b.descricao ?? antes.descricao, categoria: b.categoria !== undefined ? b.categoria : antes.categoria,
      valor: b.valor ?? antes.valor, vencimento: b.vencimento ?? antes.vencimento,
      recebedor_id: b.recebedor_id !== undefined ? b.recebedor_id : antes.recebedorId,
    }, hoje);
    if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
    const v = lido.valor;
    if (v.recebedorId !== antes.recebedorId) {
      const rec = await recebedorDaEmpresa(oid, v.recebedorId);
      if (rec === false || (rec && !rec.ativo)) { res.status(400).json({ error: "Recebedor não encontrado (ou arquivado)." }); return; }
      mudanca.recebedorId = v.recebedorId; mudou.push(rec ? `recebedor: ${rec.nome}` : "sem recebedor");
    }
    if (v.tipo !== antes.tipo) { mudanca.tipo = v.tipo; mudou.push(`tipo: ${v.tipo}`); }
    if (v.descricao !== antes.descricao) { mudanca.descricao = v.descricao; mudou.push(`descrição: ${v.descricao}`); }
    if ((v.categoria ?? null) !== (antes.categoria ?? null)) { mudanca.categoria = v.categoria; mudou.push(`categoria: ${v.categoria ?? "—"}`); }
    if (v.valor !== cent(antes.valor)) { mudanca.valor = decimalDoBanco(v.valor)!; mudou.push(`valor: ${reais(cent(antes.valor))} → ${reais(v.valor)}`); }
    if (v.vencimento !== antes.vencimento) { mudanca.vencimento = v.vencimento; mudou.push(`vencimento: ${dataBr(antes.vencimento)} → ${dataBr(v.vencimento)}`); }
  } else {
    // Pago/recebido, ou nascido de um split: só o texto muda. Valor, data e recebedor contam uma história que já aconteceu.
    const valorVeio = b.valor !== undefined && lerDecimal(b.valor, 2) !== cent(antes.valor);
    const outros = (b.vencimento !== undefined && b.vencimento !== antes.vencimento) || (b.tipo !== undefined && b.tipo !== antes.tipo)
      || (b.recebedor_id !== undefined && lerId(b.recebedor_id) !== antes.recebedorId) || valorVeio;
    if (outros) {
      res.status(409).json({
        error: antes.origem === "split"
          ? "Este lançamento nasceu de um recebimento com split: valores, datas e recebedor não mudam aqui. Estorne o recebimento e registre de novo."
          : "Este lançamento já foi pago ou recebido: desfaça a liquidação antes de mudar valor, vencimento ou recebedor.",
      });
      return;
    }
    if (b.descricao !== undefined) {
      const d = String(b.descricao ?? "").replace(/\s+/g, " ").trim();
      if (!d) { res.status(400).json({ error: "Descreva o lançamento." }); return; }
      if (d.length > MAX_DESCRICAO) { res.status(400).json({ error: `A descrição passa de ${MAX_DESCRICAO} caracteres.` }); return; }
      if (d !== antes.descricao) { mudanca.descricao = d; mudou.push(`descrição: ${d}`); }
    }
    if (b.categoria !== undefined) {
      const c = String(b.categoria ?? "").replace(/\s+/g, " ").trim();
      if (c.length > MAX_CATEGORIA) { res.status(400).json({ error: `A categoria passa de ${MAX_CATEGORIA} caracteres.` }); return; }
      if ((c || null) !== (antes.categoria ?? null)) { mudanca.categoria = c || null; mudou.push(`categoria: ${c || "—"}`); }
    }
  }
  if (!mudou.length) { res.json(await umLancamentoParaTela(oid, antes)); return; }
  const recs = await recebedoresDa(oid);
  const l = await db.transaction(async (tx) => {
    const [l] = await tx.update(finLancamentosTable).set(mudanca).where(and(eq(finLancamentosTable.id, id), eq(finLancamentosTable.ownerId, oid))).returning();
    await auditar(tx, oid, req, "FIN_LANCAMENTO_ALTERADO", `Lançamento "${antes.descricao}" alterado: ${mudou.join("; ")}.`, {
      acao: "EDICAO_LANCAMENTO", descricao: `alterou “${antes.descricao}”: ${mudou.join("; ")}`,
      alvoTipo: "lancamento", alvoId: id, valorCentavos: cent(l!.valor),
      // Valor, vencimento, recebedor ou tipo de algo já salvo: é o que a Governança destaca.
      alerta: mudanca.valor !== undefined || mudanca.vencimento !== undefined || mudanca.recebedorId !== undefined || mudanca.tipo !== undefined,
      antes: retratoDoLancamento(antes, antes.recebedorId ? recs.get(antes.recebedorId) : null),
      depois: retratoDoLancamento(l!, l!.recebedorId ? recs.get(l!.recebedorId) : null),
    });
    return l!;
  });
  res.json(await umLancamentoParaTela(oid, l));
});

router.delete("/financeiro/lancamentos/:id", async (req, res): Promise<void> => {
  const id = idDaUrl(req, res); if (id === null) return;
  const oid = ownerId(req);
  const l = await lancamentoDaEmpresa(oid, id);
  if (!l) { res.status(404).json({ error: "Lançamento não encontrado." }); return; }
  if (l.origem === "split") { res.status(409).json({ error: "Este lançamento faz parte de um recebimento com split: estorne o recebimento para tirar tudo de uma vez." }); return; }
  if (l.status === "liquidado") { res.status(409).json({ error: "Este lançamento já foi pago ou recebido: desfaça a liquidação antes de excluir." }); return; }
  const rec = l.recebedorId ? await recebedorDaEmpresa(oid, l.recebedorId) : null;
  const x = await db.transaction(async (tx) => {
    const [x] = await tx.delete(finLancamentosTable).where(and(eq(finLancamentosTable.id, id), eq(finLancamentosTable.ownerId, oid), eq(finLancamentosTable.status, "pendente"))).returning();
    if (!x) return null;
    await auditar(tx, oid, req, "FIN_LANCAMENTO_EXCLUIDO", `${l.tipo === "despesa" ? "Despesa" : "Receita"} excluída: ${l.descricao} — ${reais(cent(l.valor))}, vencimento ${dataBr(l.vencimento)}.`, {
      acao: "LANCAMENTO_EXCLUIDO", descricao: `excluiu a ${l.tipo} “${l.descricao}” de ${reais(cent(l.valor))} (vencimento ${dataBr(l.vencimento)})`,
      alvoTipo: "lancamento", alvoId: id, valorCentavos: cent(l.valor), alerta: true, antes: retratoDoLancamento(x, rec || null),
    });
    return x;
  });
  if (!x) { res.status(409).json({ error: "Este lançamento acabou de ser liquidado por outra pessoa: atualize a tela." }); return; }
  res.json({ excluido: true });
});

// ── Aprovar e liquidar / desfazer ───────────────────────────────────────────
router.post("/financeiro/lancamentos/:id/liquidar", async (req, res): Promise<void> => {
  const id = idDaUrl(req, res); if (id === null) return;
  const oid = ownerId(req);
  const b = (req.body ?? {}) as Record<string, unknown>;
  const l = await lancamentoDaEmpresa(oid, id);
  if (!l) { res.status(404).json({ error: "Lançamento não encontrado." }); return; }
  if (l.status === "liquidado") { res.status(409).json({ error: `Este lançamento já foi ${l.tipo === "despesa" ? "pago" : "recebido"} em ${dataBr(l.liquidadoEm)} (${l.liquidadoPorNome ?? "—"}).` }); return; }
  const data = lerDataDaLiquidacao(b.data, hojeEmBrasilia(), l.tipo as "receita" | "despesa");
  if (!data.ok) { res.status(400).json({ error: data.erro }); return; }
  const mudanca: Partial<typeof finLancamentosTable.$inferInsert> = {};
  let taxaTexto = "";
  const repasse = l.origem === "split" && l.tipo === "despesa" && l.fatia !== null;
  if (repasse && b.taxa !== undefined) {
    const ajuste = liquidacaoDoRepasse(cent(l.fatia), (l.taxaQuem === "empresa" ? "empresa" : "parceiro"), lerTaxa(b.taxa));
    if (!ajuste.ok) { res.status(400).json({ error: ajuste.erro }); return; }
    if (ajuste.valor.taxa !== cent(l.taxa)) {
      mudanca.taxa = decimalDoBanco(ajuste.valor.taxa)!; mudanca.valor = decimalDoBanco(ajuste.valor.valor)!;
      taxaTexto = ` Taxa conferida na hora: ${reais(cent(l.taxa))} → ${reais(ajuste.valor.taxa)}.`;
    }
  }
  const rec = l.recebedorId ? await recebedorDaEmpresa(oid, l.recebedorId) : null;
  const x = await db.transaction(async (tx) => {
    const [x] = await tx.update(finLancamentosTable).set({
      ...mudanca, status: "liquidado", liquidadoEm: data.valor, liquidadoPor: quem(req), liquidadoPorNome: operador(req),
    }).where(and(eq(finLancamentosTable.id, id), eq(finLancamentosTable.ownerId, oid), eq(finLancamentosTable.status, "pendente"))).returning();
    if (!x) return null;
    const valor = cent(x.valor), taxa = cent(x.taxa);
    const nome = rec ? rec.nome : null;
    const quando = data.valor === hojeEmBrasilia() ? "" : `, com data de ${dataBr(data.valor)}`;
    const mais = taxa ? ` + taxa ${reais(taxa)}` : "";
    await auditar(tx, oid, req, "FIN_LIQUIDADO", x.tipo === "despesa"
      ? `Pagamento aprovado e liquidado em ${dataBr(data.valor)}: ${x.descricao}${nome ? ` (${nome})` : ""} — ${reais(valor)}${taxa ? ` + taxa ${reais(taxa)} (sai do caixa ${reais(valor + taxa)})` : ""}.${taxaTexto}`
      : `Recebimento confirmado em ${dataBr(data.valor)}: ${x.descricao} — ${reais(valor)}.`, {
      acao: repasse ? "SPLIT_APROVADO" : x.tipo === "despesa" ? "PAGAMENTO_CONTA" : "RECEBIMENTO_CONTA",
      descricao: repasse
        ? `aprovou e pagou o repasse para ${nome ?? "o parceiro"} — ${reais(valor)}${mais}${quando}${taxaTexto ? ` (a taxa mudou na hora: ${reais(cent(l.taxa))} → ${reais(taxa)})` : ""}`
        : x.tipo === "despesa"
          ? `pagou a conta “${x.descricao}”${nome ? ` (${nome})` : ""} — ${reais(valor)}${mais}${quando}`
          : `confirmou o recebimento de “${x.descricao}” — ${reais(valor)}${quando}`,
      alvoTipo: "lancamento", alvoId: id, valorCentavos: x.tipo === "despesa" ? valor + taxa : valor,
      alerta: taxaTexto !== "",
      antes: retratoDoLancamento(l, rec || null), depois: retratoDoLancamento(x, rec || null),
    });
    return x;
  });
  if (!x) {
    const agora = await lancamentoDaEmpresa(oid, id);
    res.status(agora ? 409 : 404).json({ error: agora ? "Outra pessoa liquidou este lançamento agora há pouco: atualize a tela." : "Este lançamento não existe mais (o recebimento foi estornado)." });
    return;
  }
  res.json(await umLancamentoParaTela(oid, x));
});

router.post("/financeiro/lancamentos/:id/desfazer", async (req, res): Promise<void> => {
  const id = idDaUrl(req, res); if (id === null) return;
  const oid = ownerId(req);
  const l = await lancamentoDaEmpresa(oid, id);
  if (!l) { res.status(404).json({ error: "Lançamento não encontrado." }); return; }
  if (l.status !== "liquidado") { res.status(409).json({ error: "Este lançamento ainda está pendente." }); return; }
  if (l.origem === "split" && l.tipo === "receita") { res.status(409).json({ error: "Este é o recebimento de um split: para desfazê-lo, use “Estornar recebimento”." }); return; }
  const rec = l.recebedorId ? await recebedorDaEmpresa(oid, l.recebedorId) : null;
  const x = await db.transaction(async (tx) => {
    const [x] = await tx.update(finLancamentosTable).set({ status: "pendente", liquidadoEm: null, liquidadoPor: null, liquidadoPorNome: null })
      .where(and(eq(finLancamentosTable.id, id), eq(finLancamentosTable.ownerId, oid), eq(finLancamentosTable.status, "liquidado"))).returning();
    if (!x) return null;
    await auditar(tx, oid, req, "FIN_LIQUIDACAO_DESFEITA", `Liquidação desfeita: ${l.descricao} — ${reais(cent(l.valor))} (estava ${l.tipo === "despesa" ? "paga" : "recebida"} em ${dataBr(l.liquidadoEm)} por ${l.liquidadoPorNome ?? "—"}). Voltou para pendente.`, {
      acao: "BAIXA_DESFEITA",
      descricao: `desfez a baixa de “${l.descricao}” (${reais(cent(l.valor))}, ${l.tipo === "despesa" ? "paga" : "recebida"} em ${dataBr(l.liquidadoEm)} por ${l.liquidadoPorNome ?? "—"}), que voltou a ficar pendente`,
      alvoTipo: "lancamento", alvoId: id, valorCentavos: cent(l.valor), alerta: true,
      antes: retratoDoLancamento(l, rec || null), depois: retratoDoLancamento(x, rec || null),
    });
    return x;
  });
  if (!x) { res.status(409).json({ error: "Este lançamento mudou agora há pouco: atualize a tela." }); return; }
  res.json(await umLancamentoParaTela(oid, x));
});

// ═════════════════════════════════════════════════════════════════════════════
// O RECEBIMENTO COM SPLIT
// ═════════════════════════════════════════════════════════════════════════════
/** A resposta de um recebimento com split: a receita, os repasses e o que ficou com a empresa. */
async function respostaDoRecebimento(oid: number, receita: FinLancamento, hoje: string) {
  const repasses = await db.select().from(finLancamentosTable)
    .where(and(eq(finLancamentosTable.ownerId, oid), eq(finLancamentosTable.recebimentoId, receita.id))).orderBy(asc(finLancamentosTable.id));
  const recs = await recebedoresDa(oid);
  const filhos = new Map([[receita.id, repasses]]);
  const pais = new Map([[receita.id, receita]]);
  const r = lerRetrato(receita.split);
  return {
    recebimento: lancamentoParaTela(receita, recs, hoje, filhos, pais),
    repasses: repasses.map((x) => lancamentoParaTela(x, recs, hoje, filhos, pais)),
    split: { retido_centavos: r?.retido ?? null, soma_liquido_centavos: r?.soma_liquido ?? null, soma_taxas_centavos: r?.soma_taxas ?? null },
  };
}

router.post("/financeiro/recebimentos", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const hoje = hojeEmBrasilia();
  const b = (req.body ?? {}) as Record<string, unknown>;
  const chave = lerChaveDeEnvio(b.chave);
  if (!chave.ok) { res.status(400).json({ error: chave.erro }); return; }
  const repetido = await jaGravado(oid, chave.valor);
  if (repetido) {
    if (repetido.origem !== "split" || repetido.tipo !== "receita") { res.status(409).json({ error: "Esta chave de envio já foi usada em outro lançamento." }); return; }
    res.json({ ...(await respostaDoRecebimento(oid, repetido, hoje)), repetido: true });
    return;
  }
  const descricao = String(b.descricao ?? "").replace(/\s+/g, " ").trim();
  if (!descricao) { res.status(400).json({ error: "Descreva o recebimento (ex.: Venda do pedido 1234)." }); return; }
  if (descricao.length > MAX_DESCRICAO) { res.status(400).json({ error: `A descrição passa de ${MAX_DESCRICAO} caracteres.` }); return; }
  const categoria = String(b.categoria ?? "").replace(/\s+/g, " ").trim() || null;
  if (categoria && categoria.length > MAX_CATEGORIA) { res.status(400).json({ error: `A categoria passa de ${MAX_CATEGORIA} caracteres.` }); return; }
  const recebidoEm = lerDataDaLiquidacao(b.recebido_em, hoje, "receita");
  if (!recebidoEm.ok) { res.status(400).json({ error: recebidoEm.erro }); return; }
  const venc = lerData(b.vencimento_repasses, "Data de pagamento dos repasses");
  if (!venc.ok) { res.status(400).json({ error: venc.erro }); return; }
  const vencimento = venc.valor ?? recebidoEm.valor;
  if (vencimento < recebidoEm.valor) { res.status(400).json({ error: "A data para pagar os parceiros não pode ser antes do recebimento." }); return; }
  if (vencimento > limiteDoVencimento(hoje)) { res.status(400).json({ error: "A data para pagar os parceiros fica no máximo dez anos à frente." }); return; }
  const brutas = Array.isArray(b.linhas) ? (b.linhas as Record<string, unknown>[]) : [];
  if (brutas.length > MAX_LINHAS_SPLIT) { res.status(400).json({ error: `Até ${MAX_LINHAS_SPLIT} recebedores por recebimento.` }); return; }
  const linhas: LinhaDoSplit[] = brutas.map((x) => {
    const modo: ModoSplit = x?.modo === "fixo" ? "fixo" : "pct";
    const rid = lerId(x?.recebedor_id);
    return { recebedor: rid === null || Number.isNaN(rid) ? null : rid, modo, parte: lerParte(modo, x?.parte), taxa: lerTaxa(x?.taxa), quem: x?.quem === "empresa" ? "empresa" : "parceiro" };
  });
  // Os recebedores precisam ser desta empresa, e estar ativos.
  const ids = [...new Set(linhas.map((l) => l.recebedor).filter((x): x is number => x !== null))];
  const recs = ids.length
    ? await db.select().from(finRecebedoresTable).where(and(eq(finRecebedoresTable.ownerId, oid), inArray(finRecebedoresTable.id, ids)))
    : [];
  const porId = new Map(recs.map((r) => [r.id, r]));
  for (const [i, l] of linhas.entries()) {
    if (l.recebedor !== null && (!porId.has(l.recebedor) || !porId.get(l.recebedor)!.ativo)) {
      res.status(400).json({ error: `O recebedor da linha ${i + 1} não foi encontrado (ou está arquivado).` });
      return;
    }
  }
  const total = lerParte("fixo", b.valor_total);
  const split = calcularSplit(total, linhas);
  const nome = (i: number) => (linhas[i]?.recebedor ? porId.get(linhas[i]!.recebedor!)?.nome : null) ?? `a linha ${i + 1}`;
  if (!split.ok) { res.status(400).json({ error: mensagemDoSplit(split, nome) ?? "Confira os valores do split." }); return; }

  let criado: { receita: FinLancamento; repasses: FinLancamento[] };
  try {
  criado = await db.transaction(async (tx) => {
    const retrato: Retrato = {
      versao: 1, total: split.total!,
      linhas: linhas.map((l, i) => {
        const c = split.linhas[i]!, r = porId.get(l.recebedor!)!;
        return { recebedor_id: r.id, nome: r.nome, documento: r.documento, modo: l.modo, parte: l.parte!, fatia: c.fatia!, taxa: c.taxa, quem: l.quem, liquido: c.liquido!, lancamento_id: null };
      }),
      soma_liquido: split.somaLiquido, soma_taxas: split.somaTaxas, retido: split.retido!,
    };
    const [receita] = await tx.insert(finLancamentosTable).values({
      ownerId: oid, tipo: "receita", origem: "split", descricao, categoria: categoria ?? "Recebimento com split",
      valor: decimalDoBanco(split.total!)!, taxa: "0", vencimento: recebidoEm.valor, status: "liquidado", liquidadoEm: recebidoEm.valor,
      liquidadoPor: quem(req), liquidadoPorNome: operador(req), split: retrato, criadoPor: quem(req), criadoPorNome: operador(req),
      chave: chave.valor,
    }).returning();
    const repasses = linhas.length ? await tx.insert(finLancamentosTable).values(linhas.map((l, i) => {
      const c = split.linhas[i]!, r = porId.get(l.recebedor!)!;
      return {
        ownerId: oid, tipo: "despesa", origem: "split", descricao: `Repasse para ${r.nome}`, categoria: "Repasse a parceiro",
        valor: decimalDoBanco(c.liquido!)!, taxa: decimalDoBanco(c.taxa)!, taxaQuem: l.quem, fatia: decimalDoBanco(c.fatia!)!,
        vencimento, status: "pendente", recebedorId: r.id, recebimentoId: receita!.id, criadoPor: quem(req), criadoPorNome: operador(req),
      };
    })).returning() : [];
    retrato.linhas.forEach((x, i) => { x.lancamento_id = repasses[i]?.id ?? null; });
    const [receitaFinal] = await tx.update(finLancamentosTable).set({ split: retrato }).where(eq(finLancamentosTable.id, receita!.id)).returning();
    const partes = linhas.map((l, i) => linhaDaAuditoria(porId.get(l.recebedor!)!.nome, l, split.linhas[i]!));
    await auditar(tx, oid, req, "FIN_RECEBIMENTO_SPLIT",
      `Recebimento de ${reais(split.total!)} em ${dataBr(recebidoEm.valor)} (${descricao})`
      + (partes.length ? `: ${partes.join("; ")}. A empresa retém ${reais(split.retido!)}; o banco leva ${reais(split.somaTaxas)}. ${partes.length} repasse(s) pendente(s) para ${dataBr(vencimento)}.` : ": sem repasses — o valor inteiro fica com a empresa."), {
      acao: "SPLIT_REGISTRADO",
      descricao: `registrou o recebimento “${descricao}” de ${reais(split.total!)}`
        + (partes.length ? `, com split para ${partes.length} parceiro(s): a empresa retém ${reais(split.retido!)}` : ", sem repasses"),
      alvoTipo: "lancamento", alvoId: receita!.id, valorCentavos: split.total!,
      depois: {
        total_centavos: split.total!, recebido_em: recebidoEm.valor, repasses_vencem: vencimento,
        retido_centavos: split.retido!, taxas_centavos: split.somaTaxas,
        linhas: retrato.linhas.map((x) => ({ recebedor: x.nome, modo: x.modo, parte: x.parte, fatia_centavos: x.fatia, taxa_centavos: x.taxa, quem_absorve: x.quem, liquido_centavos: x.liquido })),
      },
    });
    return { receita: receitaFinal!, repasses };
  });
  } catch (err) {
    // O mesmo recebimento enviado duas vezes ao mesmo tempo: o segundo bate no índice único (nada dele ficou gravado) e devolve o primeiro.
    const outro = ehDuplicado(err) ? await jaGravado(oid, chave.valor) : null;
    if (outro) { res.json({ ...(await respostaDoRecebimento(oid, outro, hoje)), repetido: true }); return; }
    throw err;
  }
  res.status(201).json(await respostaDoRecebimento(oid, criado.receita, hoje));
});

router.delete("/financeiro/recebimentos/:id", async (req, res): Promise<void> => {
  const id = idDaUrl(req, res); if (id === null) return;
  const oid = ownerId(req);
  const r = await db.transaction(async (tx) => {
    const [pai] = await tx.select().from(finLancamentosTable).where(and(eq(finLancamentosTable.id, id), eq(finLancamentosTable.ownerId, oid))).for("update");
    if (!pai) return { status: 404, error: "Recebimento não encontrado." } as const;
    if (pai.origem !== "split" || pai.tipo !== "receita") return { status: 409, error: "Este lançamento não é um recebimento com split." } as const;
    const filhos = await tx.select().from(finLancamentosTable).where(and(eq(finLancamentosTable.ownerId, oid), eq(finLancamentosTable.recebimentoId, id))).for("update");
    const pagos = filhos.filter((f) => f.status === "liquidado");
    if (pagos.length) {
      return { status: 409, error: `Já ${pagos.length === 1 ? "há um repasse pago" : `há ${pagos.length} repasses pagos`} (${pagos.map((p) => p.descricao.replace(/^Repasse para /, "")).join(", ")}): desfaça o pagamento antes de estornar o recebimento.` } as const;
    }
    await tx.delete(finLancamentosTable).where(and(eq(finLancamentosTable.ownerId, oid), eq(finLancamentosTable.recebimentoId, id)));
    await tx.delete(finLancamentosTable).where(and(eq(finLancamentosTable.ownerId, oid), eq(finLancamentosTable.id, id)));
    const recs = await recebedoresDa(oid);
    await auditar(tx, oid, req, "FIN_RECEBIMENTO_ESTORNADO", `Recebimento estornado: ${pai.descricao} — ${reais(cent(pai.valor))} (recebido em ${dataBr(pai.liquidadoEm)}), com ${filhos.length} repasse(s) pendente(s) removido(s).`, {
      acao: "SPLIT_ESTORNADO",
      descricao: `estornou o recebimento “${pai.descricao}” de ${reais(cent(pai.valor))} e removeu ${filhos.length} repasse(s) pendente(s)`,
      alvoTipo: "lancamento", alvoId: id, valorCentavos: cent(pai.valor), alerta: true,
      antes: { recebimento: retratoDoLancamento(pai), repasses: filhos.map((f) => retratoDoLancamento(f, f.recebedorId ? recs.get(f.recebedorId) : null)) },
    });
    return { status: 200, repasses: filhos.length } as const;
  });
  if (r.status !== 200) { res.status(r.status).json({ error: r.error }); return; }
  res.json({ estornado: true, repasses_removidos: r.repasses });
});

// ═════════════════════════════════════════════════════════════════════════════
// A CENTRAL DE RELATÓRIOS (DRE, contas pagas, fluxo diário, repasses) e a
// exportação para o contador — registrada na trilha, com o código que confere
// a autenticidade (o selo do registro da exportação).
// ═════════════════════════════════════════════════════════════════════════════
/** "-123.45" → -12345 (o movimento do caixa pode ser negativo). */
function centavosComSinal(t: string | null | undefined): number {
  const s = String(t ?? "0").trim();
  return s.startsWith("-") ? -cent(s.slice(1)) : cent(s);
}

async function relatorioDoMes(oid: number, mes: string, hoje: string) {
  const de = primeiroDia(mes), ate = ultimoDia(mes);
  const L = finLancamentosTable;
  const [doMes, abertos, recs, [cfg]] = await Promise.all([
    db.select().from(L).where(and(eq(L.ownerId, oid), eq(L.status, "liquidado"), sql`${L.liquidadoEm} BETWEEN ${de}::date AND ${ate}::date`)),
    db.select().from(L).where(and(eq(L.ownerId, oid), eq(L.status, "pendente"), eq(L.origem, "split"), eq(L.tipo, "despesa"))),
    recebedoresDa(oid),
    db.select({ saldo: settingsTable.finSaldoInicial, em: settingsTable.finSaldoInicialEm }).from(settingsTable).where(eq(settingsTable.ownerId, oid)).orderBy(desc(settingsTable.id)).limit(1),
  ]);
  const inicial = cfg && cfg.saldo !== null && cfg.em ? { valor: cent(cfg.saldo), data: cfg.em } : null;
  const [mov] = await db.select({ m: sql<string>`COALESCE(SUM(CASE WHEN ${L.tipo} = 'receita' THEN ${L.valor} ELSE -(${L.valor} + ${L.taxa}) END), 0)::text` }).from(L)
    .where(and(eq(L.ownerId, oid), eq(L.status, "liquidado"), sql`${L.liquidadoEm} < ${de}::date`, inicial ? sql`${L.liquidadoEm} >= ${inicial.data}::date` : sql`true`));
  const conv = (l: FinLancamento): LancamentoDoRelatorio => ({
    id: l.id, tipo: l.tipo === "receita" ? "receita" : "despesa", origem: l.origem === "split" ? "split" : "manual",
    descricao: l.descricao, categoria: l.categoria ?? null, valor: cent(l.valor), taxa: cent(l.taxa),
    taxaQuem: l.taxaQuem === "empresa" ? "empresa" : l.taxaQuem === "parceiro" ? "parceiro" : null,
    vencimento: l.vencimento, status: l.status === "liquidado" ? "liquidado" : "pendente",
    liquidadoEm: l.liquidadoEm ?? null, liquidadoPorNome: l.liquidadoPorNome ?? null,
    recebedorId: l.recebedorId ?? null, recebedorNome: l.recebedorId ? recs.get(l.recebedorId)?.nome ?? null : null,
  });
  return montarRelatorio({ mes, hoje, doMes: doMes.map(conv), repassesEmAberto: abertos.map(conv), inicial, movimentoAntes: centavosComSinal(mov?.m) });
}

router.get("/financeiro/relatorios", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const hoje = hojeEmBrasilia();
  const m = lerMes(req.query.mes, mesDe(hoje));
  if (!m.ok) { res.status(400).json({ error: m.erro }); return; }
  res.json({ hoje, ...(await relatorioDoMes(oid, m.valor, hoje)) });
});

router.post("/financeiro/relatorios/exportar", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const hoje = hojeEmBrasilia();
  const b = (req.body ?? {}) as Record<string, unknown>;
  const m = lerMes(b.mes, mesDe(hoje));
  if (!m.ok) { res.status(400).json({ error: m.erro }); return; }
  const formato = b.formato === "csv" ? "csv" : b.formato === "pdf" ? "pdf" : null;
  if (!formato) { res.status(400).json({ error: "Escolha o formato: PDF ou CSV." }); return; }
  const rel = await relatorioDoMes(oid, m.valor, hoje);
  const [emp] = await db.select({ nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, oid)).limit(1);
  const empresa = emp?.nome ?? "Empresa";
  const totais = totaisDoRelatorio(rel);
  const registro = await db.transaction(async (tx) => {
    await tx.insert(auditLogsTable).values({ ownerId: oid, operador: operador(req), evento: "FIN_RELATORIO_EXPORTADO", detalhes: `Relatório de auditoria financeira de ${rel.nome_do_mes} exportado (${formato.toUpperCase()}).` });
    return registrarNaTrilha(tx, req, oid, {
      acao: "RELATORIO_EXPORTADO",
      descricao: `exportou o relatório de auditoria de ${rel.nome_do_mes} (${formato.toUpperCase()})`,
      alvoTipo: "relatorio", depois: { mes: rel.mes, formato, empresa, totais },
    });
  });
  const papel = registro.userPapel && registro.userPapel in NOME_DO_PAPEL ? NOME_DO_PAPEL[registro.userPapel as keyof typeof NOME_DO_PAPEL] : null;
  const meta = { empresa, emitidoEm: registro.timestamp, emitidoPor: `${registro.userNome}${papel ? ` (${papel})` : ""}`, codigo: codigoDoSelo(registro.hash), seloSeq: registro.seq };
  res.json({
    relatorio: { hoje, ...rel },
    meta: {
      empresa, codigo: meta.codigo, seq: registro.seq, selo: registro.hash,
      emitido_em: registro.timestamp.toISOString(), emitido_em_texto: dataHoraBr(registro.timestamp), emitido_por: meta.emitidoPor,
    },
    csv: formato === "csv" ? relatorioCsv(rel, meta) : null,
  });
});

export default router;
