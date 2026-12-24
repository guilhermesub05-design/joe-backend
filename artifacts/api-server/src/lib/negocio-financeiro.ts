// ─────────────────────────────────────────────────────────────────────────────
// As fontes automáticas do Financeiro (melhorias-72), no banco. As regras estão em negocio-financeiro-regras.ts.
//  · O negócio ganho no Kanban: lançarGanho (a janela de "Negócio ganho"), desfazerAoSairDoGanho (o card que sai
//    do Ganho leva junto a conta a receber; o que já foi recebido fica e a tela pergunta) e estornarRecebimento
//    (quem opera o Financeiro desfaz o recebimento de um negócio que saiu do Ganho).
//  · O que os clientes pagam ao JOE: lancarRecargaPaga e lancarMensalidadesPagas (dentro do aviso do Asaas).
// Tudo com a linha na trilha de auditoria do Financeiro, como os outros lançamentos.
// ─────────────────────────────────────────────────────────────────────────────
import type { Request } from "express";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, pool, finLancamentosTable, leadsTable, leadHistoryTable, auditLogsTable, companiesTable, type FinLancamento } from "@workspace/db";
import { registrarNaTrilha, type Transacao } from "./trilha";
import { reais, decimalDoBanco, lerDecimal } from "./precificacao-regras";
import { dataBr, hojeEmBrasilia } from "./financeiro-regras";
import { tokensParaTexto } from "./ia-carteira-regras";
import { getPlatformOwnerId } from "./tenant";
import {
  CATEGORIA_DO_GANHO, CATEGORIA_MENSALIDADES, CATEGORIA_RECARGAS, CATEGORIA_CREDITOS_DE_IA, FORMAS,
  chaveDoNegocio, chaveDaMensalidade, chaveDaRecargaNaPlataforma, chaveDaRecargaNaEmpresa,
  descricaoDoGanho, descricaoDaMensalidade, descricaoDaRecargaNaPlataforma, descricaoDaRecargaNaEmpresa, mensalidadesPagas,
  type Ganho, type CobrancaDoAsaas,
} from "./negocio-financeiro-regras";

export class ErroDoGanho extends Error {
  constructor(readonly status: number, mensagem: string) { super(mensagem); }
}
const cent = (v: unknown): number => (v === null || v === undefined ? 0 : (lerDecimal(String(v), 2) ?? 0));
const operador = (req: Request): string => req.user?.name ?? "Gestão";
/** O autor das linhas que o JOE grava sozinho (o aviso do Asaas). */
const SISTEMA = { user: { userId: null, name: "JOE (automático)" }, socket: { remoteAddress: null }, headers: {} } as unknown as Request;

export type NegocioParaTela = { id: number; empresa: string; nome: string; valor_centavos: number; ganho: boolean };
export type LancamentoDoNegocio = { id: number; status: "pendente" | "liquidado"; valor_centavos: number; vencimento: string; liquidado_em: string | null; descricao: string };
const doNegocioParaTela = (l: FinLancamento): LancamentoDoNegocio => ({
  id: l.id, status: l.status === "liquidado" ? "liquidado" : "pendente", valor_centavos: cent(l.valor), vencimento: l.vencimento,
  liquidado_em: l.liquidadoEm ?? null, descricao: l.descricao,
});

/** A receita que o negócio gerou (a da chave dele), se houver. */
export async function lancamentoDoNegocio(banco: Transacao | typeof db, oid: number, leadId: number): Promise<FinLancamento | null> {
  const [l] = await banco.select().from(finLancamentosTable)
    .where(and(eq(finLancamentosTable.ownerId, oid), eq(finLancamentosTable.chave, chaveDoNegocio(leadId)))).limit(1);
  return l ?? null;
}

/** O negócio é cobrado pelo Asaas (uma proposta dele tem cobrança viva)? Então o recebimento já entra sozinho. */
export async function cobradoPeloAsaas(oid: number, leadId: number): Promise<boolean> {
  const { rows } = await pool.query(
    `SELECT 1 FROM proposta_cobrancas c JOIN proposals p ON p.id = c.proposal_id AND p.owner_id = c.owner_id
      WHERE c.owner_id = $1 AND p.lead_id = $2 AND c.status NOT IN ('cancelada', 'erro') LIMIT 1`, [oid, leadId]);
  return rows.length > 0;
}

export async function situacaoDoNegocio(oid: number, lead: { id: number; empresa: string; nome: string; valor: string | number | null; estagio: string }) {
  const [l, asaas] = await Promise.all([lancamentoDoNegocio(db, oid, lead.id), cobradoPeloAsaas(oid, lead.id)]);
  return {
    negocio: { id: lead.id, empresa: lead.empresa, nome: lead.nome, valor_centavos: cent(lead.valor), ganho: lead.estagio === "ganho" } satisfies NegocioParaTela,
    lancamento: l ? doNegocioParaTela(l) : null,
    asaas,
  };
}

/**
 * Lança (ou corrige) a receita do negócio ganho: uma por negócio, pela chave. Já recebida, não muda por aqui.
 * O valor fechado vira também o valor do negócio no Kanban (o Forecast e a Carteira acompanham).
 */
export async function lancarGanho(req: Request, oid: number, lead: { id: number; empresa: string }, g: Ganho): Promise<LancamentoDoNegocio> {
  const descricao = descricaoDoGanho(lead.empresa, g.forma);
  const quem = req.user?.userId ?? null, nome = operador(req);
  return db.transaction(async (tx) => {
    // A trava do negócio: dois "Lançar" ao mesmo tempo não criam duas receitas.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(7372, ${lead.id}::int)`);
    const antes = await lancamentoDoNegocio(tx, oid, lead.id);
    if (antes?.status === "liquidado") {
      throw new ErroDoGanho(409, `Este negócio já tem o recebimento de ${reais(cent(antes.valor))} confirmado em ${dataBr(antes.liquidadoEm)}: ele não muda por aqui.`);
    }
    const valores = {
      descricao, categoria: CATEGORIA_DO_GANHO, valor: decimalDoBanco(g.valor)!, vencimento: g.data,
      status: g.recebido ? "liquidado" : "pendente", liquidadoEm: g.recebido ? g.data : null,
      liquidadoPor: g.recebido ? quem : null, liquidadoPorNome: g.recebido ? nome : null,
    };
    const [l] = antes
      ? await tx.update(finLancamentosTable).set(valores).where(eq(finLancamentosTable.id, antes.id)).returning()
      : await tx.insert(finLancamentosTable).values({
        ownerId: oid, tipo: "receita", origem: "manual", taxa: "0", ...valores,
        criadoPor: quem, criadoPorNome: nome, chave: chaveDoNegocio(lead.id), leadId: lead.id,
      }).returning();
    await tx.update(leadsTable).set({ valor: decimalDoBanco(g.valor)! }).where(and(eq(leadsTable.id, lead.id), eq(leadsTable.ownerId, oid)));
    const forma = FORMAS[g.forma];
    const texto = g.recebido
      ? `${reais(g.valor)} recebido em ${dataBr(g.data)} (${forma})`
      : `${reais(g.valor)} a receber em ${dataBr(g.data)} (${forma})`;
    await tx.insert(auditLogsTable).values({ ownerId: oid, operador: nome, evento: "FIN_NEGOCIO_LANCADO", detalhes: `Negócio ganho “${lead.empresa}” no Financeiro: ${texto}.` });
    await registrarNaTrilha(tx, req, oid, {
      acao: g.recebido ? "RECEBIMENTO_CONTA" : antes ? "EDICAO_LANCAMENTO" : "LANCAMENTO_CRIADO",
      descricao: g.recebido ? `lançou o negócio ganho “${lead.empresa}” como recebido — ${texto}`
        : antes ? `corrigiu a receita do negócio ganho “${lead.empresa}”: ${texto}` : `lançou a receita do negócio ganho “${lead.empresa}” — ${texto}`,
      alvoTipo: "lancamento", alvoId: l!.id, valorCentavos: g.valor,
    });
    await tx.insert(leadHistoryTable).values({ ownerId: oid, leadId: lead.id, tipo: "nota", titulo: "Financeiro", descricao: `Negócio ganho lançado no Financeiro: ${texto}.`, operador: nome });
    return doNegocioParaTela(l!);
  });
}

export type DesfeitoNoGanho = {
  cancelados: { lead_id: number; valor_centavos: number }[];
  recebidos: { lead_id: number; lancamento_id: number; valor_centavos: number; liquidado_em: string | null }[];
};
/**
 * Os negócios que saíram do Ganho: a receita ainda a receber sai do Financeiro (com a linha na trilha); a que já
 * foi recebida fica — é dinheiro que entrou — e volta na resposta, para a tela perguntar se desfaz.
 */
export async function desfazerAoSairDoGanho(tx: Transacao, oid: number, leadIds: number[], req: Request): Promise<DesfeitoNoGanho> {
  const r: DesfeitoNoGanho = { cancelados: [], recebidos: [] };
  if (!leadIds.length) return r;
  const linhas = await tx.select().from(finLancamentosTable)
    .where(and(eq(finLancamentosTable.ownerId, oid), inArray(finLancamentosTable.leadId, leadIds), sql`${finLancamentosTable.chave} = 'negocio:' || ${finLancamentosTable.leadId}`));
  for (const l of linhas) {
    const valor = cent(l.valor), leadId = l.leadId!;
    if (l.status === "liquidado") { r.recebidos.push({ lead_id: leadId, lancamento_id: l.id, valor_centavos: valor, liquidado_em: l.liquidadoEm ?? null }); continue; }
    await tx.delete(finLancamentosTable).where(and(eq(finLancamentosTable.id, l.id), eq(finLancamentosTable.status, "pendente")));
    await tx.insert(auditLogsTable).values({ ownerId: oid, operador: operador(req), evento: "FIN_NEGOCIO_REABERTO", detalhes: `“${l.descricao}”: a receita pendente de ${reais(valor)} saiu do Financeiro (o negócio saiu do Ganho).` });
    await registrarNaTrilha(tx, req, oid, {
      acao: "LANCAMENTO_EXCLUIDO", descricao: `tirou a receita pendente “${l.descricao}” de ${reais(valor)}: o negócio saiu do Ganho`,
      alvoTipo: "lancamento", alvoId: l.id, valorCentavos: valor,
    });
    r.cancelados.push({ lead_id: leadId, valor_centavos: valor });
  }
  return r;
}

/** Desfaz o recebimento de um negócio que saiu do Ganho (quem opera o Financeiro; fica marcado na trilha). */
export async function estornarRecebimentoDoNegocio(req: Request, oid: number, lancamentoId: number): Promise<{ valor_centavos: number }> {
  return db.transaction(async (tx) => {
    const [l] = await tx.select().from(finLancamentosTable)
      .where(and(eq(finLancamentosTable.id, lancamentoId), eq(finLancamentosTable.ownerId, oid))).for("update");
    if (!l || l.leadId === null || l.chave !== chaveDoNegocio(l.leadId)) throw new ErroDoGanho(404, "Lançamento de negócio não encontrado.");
    const [lead] = await tx.select({ estagio: leadsTable.estagio }).from(leadsTable).where(and(eq(leadsTable.id, l.leadId), eq(leadsTable.ownerId, oid)));
    if (lead?.estagio === "ganho") throw new ErroDoGanho(409, "O negócio está no Ganho: o recebimento dele continua no Financeiro.");
    const valor = cent(l.valor);
    await tx.delete(finLancamentosTable).where(eq(finLancamentosTable.id, l.id));
    await tx.insert(auditLogsTable).values({ ownerId: oid, operador: operador(req), evento: "FIN_NEGOCIO_ESTORNADO", detalhes: `“${l.descricao}”: o recebimento de ${reais(valor)}${l.liquidadoEm ? ` (${dataBr(l.liquidadoEm)})` : ""} foi desfeito — o negócio saiu do Ganho.` });
    await registrarNaTrilha(tx, req, oid, {
      acao: "LANCAMENTO_EXCLUIDO", descricao: `desfez o recebimento “${l.descricao}” de ${reais(valor)}${l.liquidadoEm ? `, recebido em ${dataBr(l.liquidadoEm)}` : ""}: o negócio saiu do Ganho`,
      alvoTipo: "lancamento", alvoId: l.id, valorCentavos: valor, alerta: true,
    });
    if (l.leadId) await tx.insert(leadHistoryTable).values({ ownerId: oid, leadId: l.leadId, tipo: "nota", titulo: "Financeiro", descricao: `Recebimento de ${reais(valor)} desfeito no Financeiro: o negócio saiu do Ganho.`, operador: operador(req) });
    return { valor_centavos: valor };
  });
}

// ── O que os clientes pagam ao JOE ──────────────────────────────────────────
type Automatico = { empresa: number; tipo: "receita" | "despesa"; chave: string; descricao: string; categoria: string; valor: number; data: string };
/** Um lançamento que o JOE grava sozinho, pago na data, uma vez só (a chave). Devolve se gravou agora. */
async function lancarSozinho(tx: Transacao, a: Automatico): Promise<boolean> {
  const { rows } = await tx.execute(sql`
    INSERT INTO fin_lancamentos (owner_id, tipo, origem, descricao, categoria, valor, taxa, vencimento, status, liquidado_em, liquidado_por_nome, criado_por_nome, chave)
    VALUES (${a.empresa}, ${a.tipo}, 'manual', ${a.descricao}, ${a.categoria}, ${decimalDoBanco(a.valor)}::numeric, 0, ${a.data}::date, 'liquidado', ${a.data}::date, 'JOE (automático)', 'JOE (automático)', ${a.chave})
    ON CONFLICT (owner_id, chave) WHERE chave IS NOT NULL DO NOTHING
    RETURNING id`);
  const id = (rows[0] as { id: number } | undefined)?.id;
  if (!id) return false;
  await registrarNaTrilha(tx, SISTEMA, a.empresa, {
    acao: a.tipo === "receita" ? "RECEBIMENTO_CONTA" : "PAGAMENTO_CONTA",
    descricao: `${a.tipo === "receita" ? "registrou a receita" : "registrou a despesa paga"} “${a.descricao}” — ${reais(a.valor)}, em ${dataBr(a.data)} (aviso do Asaas)`,
    alvoTipo: "lancamento", alvoId: Number(id), valorCentavos: a.valor,
  });
  return true;
}

const nomeDaEmpresa = async (tx: Transacao, id: number): Promise<string> =>
  (await tx.select({ nome: companiesTable.nome }).from(companiesTable).where(eq(companiesTable.id, id)).limit(1))[0]?.nome ?? `empresa ${id}`;

/**
 * A recarga de créditos de IA paga: a despesa paga no Financeiro da empresa e a receita na empresa da plataforma
 * (a do Master Admin). A própria plataforma comprando de si mesma não lança nada.
 */
export async function lancarRecargaPaga(tx: Transacao, recargaId: number): Promise<string> {
  const { rows } = await tx.execute(sql`
    SELECT owner_id, tokens, valor_centavos, to_char(COALESCE(pago_em, now()) AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD') AS dia
      FROM ia_recargas WHERE id = ${recargaId} AND status = 'paga'`);
  const r = rows[0] as { owner_id: number; tokens: string; valor_centavos: number; dia: string } | undefined;
  if (!r) return "recarga não paga: nada no Financeiro";
  const empresa = Number(r.owner_id), valor = Number(r.valor_centavos), tokens = tokensParaTexto(Number(r.tokens));
  const plataforma = await getPlatformOwnerId();
  if (!valor || plataforma === empresa) return "recarga da própria plataforma: nada no Financeiro";
  const naEmpresa = await lancarSozinho(tx, {
    empresa, tipo: "despesa", chave: chaveDaRecargaNaEmpresa(recargaId), descricao: descricaoDaRecargaNaEmpresa(tokens), categoria: CATEGORIA_CREDITOS_DE_IA, valor, data: r.dia,
  });
  const naPlataforma = plataforma ? await lancarSozinho(tx, {
    empresa: plataforma, tipo: "receita", chave: chaveDaRecargaNaPlataforma(recargaId), descricao: descricaoDaRecargaNaPlataforma(await nomeDaEmpresa(tx, empresa), tokens),
    categoria: CATEGORIA_RECARGAS, valor, data: r.dia,
  }) : false;
  return `financeiro: despesa ${naEmpresa ? "lançada" : "já estava"}, receita da plataforma ${naPlataforma ? "lançada" : plataforma ? "já estava" : "sem empresa da plataforma"}`;
}

/** As mensalidades pagas de uma assinatura viram receita na empresa da plataforma (uma por pagamento do Asaas). */
export async function lancarMensalidadesPagas(tx: Transacao, a: { empresaId: number; plano: string }, planoNome: string, cobrancas: readonly CobrancaDoAsaas[]): Promise<number> {
  const plataforma = await getPlatformOwnerId();
  if (!plataforma || plataforma === a.empresaId) return 0;
  const pagas = mensalidadesPagas(cobrancas, hojeEmBrasilia());
  if (!pagas.length) return 0;
  const nome = await nomeDaEmpresa(tx, a.empresaId);
  let novas = 0;
  for (const p of pagas) {
    if (await lancarSozinho(tx, {
      empresa: plataforma, tipo: "receita", chave: chaveDaMensalidade(p.id), descricao: descricaoDaMensalidade(nome, planoNome, p.data),
      categoria: CATEGORIA_MENSALIDADES, valor: p.valor, data: p.data,
    })) novas++;
  }
  return novas;
}
