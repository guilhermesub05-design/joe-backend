import { pool } from "@workspace/db";
import { planoEfetivo, NOME_PLANO } from "./plano";
import { PRECO_MENSAL, ehPlanoPago, mensalEquivalente } from "./cobranca-regras";
import { assinaturaDaEmpresa } from "./cobranca-banco";
import {
  limitesDoMes, mesAnterior, relatorioDeValor, type NumerosDoMes, type RelatorioDeValor,
} from "./valor-regras";

// ─────────────────────────────────────────────────────────────────────────────
// O relatório de valor (venda de licenças, item 5) — as contas no banco.
// Uma consulta por mês, tudo filtrado pela empresa. "Ganho" é a mesma regra
// do resto do JOE: com colunas de ganho no Kanban, estar numa delas; sem
// nenhuma, o estágio "ganho". A data é a do fechamento (closed_at).
// ─────────────────────────────────────────────────────────────────────────────

const SQL_DO_MES = `
WITH ganhas AS (SELECT id FROM board_lists WHERE owner_id = $1 AND is_won),
fechados AS (
  SELECT l.valor FROM leads l
  WHERE l.owner_id = $1 AND l.closed_at >= $2 AND l.closed_at < $3
    AND (CASE WHEN EXISTS (SELECT 1 FROM ganhas) THEN l.list_id IN (SELECT id FROM ganhas) ELSE l.estagio = 'ganho' END)
)
SELECT
  (SELECT count(*)::int FROM fechados) AS ganhos,
  (SELECT coalesce(sum(valor), 0)::float FROM fechados) AS valor_ganho,
  (SELECT count(*)::int FROM leads WHERE owner_id = $1 AND data_criacao >= $2 AND data_criacao < $3) AS leads_novos,
  (SELECT count(*)::int FROM leads WHERE owner_id = $1 AND data_criacao >= $2 AND data_criacao < $3
     AND (utm_campaign IS NOT NULL OR utm_source IS NOT NULL OR origem ILIKE 'site%')) AS leads_do_site,
  (SELECT count(*)::int FROM reunioes WHERE owner_id = $1 AND created_at >= $2 AND created_at < $3) AS reunioes_analisadas,
  (SELECT count(*)::int FROM proposals WHERE owner_id = $1 AND created_at >= $2 AND created_at < $3) AS propostas,
  (SELECT count(*)::int FROM meetings WHERE owner_id = $1 AND created_at >= $2 AND created_at < $3) AS reunioes_agendadas,
  (SELECT count(*)::int FROM funil_mensagens WHERE owner_id = $1 AND remetente = 'bot' AND criado_em >= $2 AND criado_em < $3) AS mensagens_automaticas
`;

export async function numerosDoMes(oid: number, mes: string): Promise<NumerosDoMes> {
  const { de, ate } = limitesDoMes(mes);
  const { rows } = await pool.query(SQL_DO_MES, [oid, de, ate]);
  const r = (rows[0] ?? {}) as Record<string, unknown>;
  const int = (k: string) => Math.max(0, Number(r[k] ?? 0) | 0);
  return {
    ganhos: int("ganhos"), valorGanho: Math.max(0, Number(r.valor_ganho ?? 0)), leadsNovos: int("leads_novos"), leadsDoSite: int("leads_do_site"),
    reunioesAnalisadas: int("reunioes_analisadas"), propostas: int("propostas"), reunioesAgendadas: int("reunioes_agendadas"),
    mensagensAutomaticas: int("mensagens_automaticas"),
  };
}

/** O relatório do mês da empresa, com o mês anterior para comparar e o plano em vigor. */
export async function relatorioDaEmpresa(oid: number, mes: string): Promise<RelatorioDeValor & { plano: string; plano_nome: string; preco: number | null }> {
  const [atual, anterior, emVigor, assinatura] = await Promise.all([
    numerosDoMes(oid, mes), numerosDoMes(oid, mesAnterior(mes)), planoEfetivo(oid), assinaturaDaEmpresa(oid).catch(() => null),
  ]);
  const plano = emVigor.plano as keyof typeof NOME_PLANO;
  // O que a empresa paga de fato por mês: a assinatura em vigor (o anual
  // dividido por 12, os vendedores avulsos somados); sem ela, a tabela.
  const paga = assinatura && (assinatura.status === "ativa" || assinatura.status === "atrasada") && assinatura.plano === plano;
  const preco = !ehPlanoPago(plano) ? null : paga ? mensalEquivalente(Number(assinatura!.valor), assinatura!.ciclo) : PRECO_MENSAL[plano];
  const planoNome = NOME_PLANO[plano] ?? String(plano);
  return { ...relatorioDeValor({ mes, atual, anterior, preco, planoNome }), plano, plano_nome: planoNome, preco };
}
