// Issue #7: a tabela de custos da IA (o preço de cada modelo e o dólar), guardada nos ajustes da plataforma
// e lembrada por 60 s; e a margem de IA de cada empresa no mês, para o Command Center.
import { pool } from "@workspace/db";
import { gravarAjuste, lerAjuste } from "./ajustes-plataforma";
import { CUSTOS_PADRAO, lerTabelaDeCustos, margemDoMes, type LinhaDeMargem, type TabelaDeCustos } from "./ia-custo-regras";
import { conversasDeTokens, conversasRestantes, pacoteDeRecarga, tokensPorPlano, cotaComTeste } from "./ia-carteira-regras";
import { NOME_PLANO } from "./plano-regras";

const CHAVE = "ia_custos";
let lembrada: { t: TabelaDeCustos; em: number } | null = null;

export async function tabelaDeCustos(): Promise<TabelaDeCustos> {
  if (lembrada && Date.now() - lembrada.em < 60_000) return lembrada.t;
  const salvo = await lerAjuste(CHAVE).catch(() => undefined);
  const t = salvo === undefined ? CUSTOS_PADRAO : lerTabelaDeCustos(salvo).tabela;
  lembrada = { t, em: Date.now() };
  return t;
}
/** A tabela que vale agora, sem esperar o banco (a chamada de IA não para por isso). */
export function tabelaLembrada(): TabelaDeCustos {
  if (!lembrada || Date.now() - lembrada.em >= 60_000) void tabelaDeCustos().catch(() => undefined);
  return lembrada?.t ?? CUSTOS_PADRAO;
}

export async function gravarTabelaDeCustos(v: unknown, porQuem: string): Promise<{ tabela: TabelaDeCustos; erros: string[] }> {
  const r = lerTabelaDeCustos(v);
  if (r.erros.length) return r;
  await gravarAjuste(CHAVE, r.tabela, porQuem);
  lembrada = { t: r.tabela, em: Date.now() };
  return r;
}

/**
 * Uma linha por empresa com consumo ou assinatura no mês: o plano, as conversas usadas, a franquia, os
 * pacotes pagos no mês, o custo da IA em reais, a mensalidade (o equivalente mensal da assinatura) e a margem.
 */
export async function margensDoMes(mes: string): Promise<LinhaDeMargem[]> {
  const t = await tabelaDeCustos();
  const pacote = pacoteDeRecarga();
  const tokens = tokensPorPlano();
  const { rows } = await pool.query(
    `WITH uso AS (
       SELECT owner_id, SUM(tokens)::bigint AS tokens, SUM(custo_usd)::float AS custo FROM ia_consumo_empresa WHERE dia LIKE $1 || '%' GROUP BY owner_id
     ), pac AS (
       SELECT owner_id, COUNT(*)::int AS n, COALESCE(SUM(valor_centavos), 0)::int AS centavos FROM ia_recargas
        WHERE status = 'paga' AND to_char(pago_em AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM') = $1 GROUP BY owner_id
     ), ass AS (
       SELECT empresa_id, plano, CASE WHEN ciclo = 'anual' THEN valor::float / 12 ELSE valor::float END AS mensal
         FROM assinaturas WHERE status IN ('ativa', 'atrasada')
     )
     SELECT c.id, c.nome, COALESCE(s.plan, 'free') AS plano, ass.plano AS plano_pago, COALESCE(uso.tokens, 0) AS tokens, COALESCE(uso.custo, 0) AS custo,
            COALESCE(pac.n, 0) AS pacotes, COALESCE(pac.centavos, 0) AS centavos, COALESCE(ass.mensal, 0) AS mensal
       FROM companies c
       LEFT JOIN uso ON uso.owner_id = c.id LEFT JOIN pac ON pac.owner_id = c.id LEFT JOIN ass ON ass.empresa_id = c.id
       LEFT JOIN LATERAL (SELECT plan FROM settings WHERE owner_id = c.id ORDER BY id DESC LIMIT 1) s ON true
      WHERE uso.owner_id IS NOT NULL OR ass.empresa_id IS NOT NULL`, [mes]);
  return (rows as Array<Record<string, unknown>>).map((r) => {
    const plano = String(r.plano_pago ?? r.plano);
    const cota = plano === "personalizado" ? 500 * 4000 : cotaComTeste(tokens[plano as keyof typeof tokens] ?? 0, false);
    const m = margemDoMes({ custoUsd: Number(r.custo), dolar: t.dolar, mensalidade: Number(r.mensal), receitaPacotes: Number(r.centavos) / 100 });
    return {
      empresa: Number(r.id), nome: String(r.nome ?? ""), plano: plano === "personalizado" ? "Personalizado" : NOME_PLANO[plano as keyof typeof NOME_PLANO] ?? plano,
      conversas: conversasDeTokens(Number(r.tokens)), franquia: conversasRestantes(cota), pacotes: Number(r.pacotes),
      custo: m.custo, mensalidade: Math.round(Number(r.mensal) * 100) / 100, receitaPacotes: Number(r.centavos) / 100, margem: m.margem, noPrejuizo: m.noPrejuizo,
    };
  }).sort((a, b) => b.custo - a.custo || a.nome.localeCompare(b.nome));
}
// O pacote extra (para a tela do Command Center saber o preço de cada um).
export const pacoteEmConversas = () => ({ conversas: conversasRestantes(pacoteDeRecarga().tokens), centavos: pacoteDeRecarga().centavos });
