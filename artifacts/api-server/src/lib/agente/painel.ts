// Painel do Jarvis: o que o JOE fez no período (histórico dos negócios, alertas de risco, lembranças) e o resultado
// dos negócios que ele tocou. Escopado por empresa e papel (o vendedor vê o dele).
import { pool } from "@workspace/db";
import type { Alcance } from "../alcance";
import { NOME_DO_TIPO, resultadoDosTocados, tipoDoRegistro, type TipoFeito } from "./painel-regras";

export async function painelDoJoe(oid: number, alc: Alcance, uid: number | null, dias: number) {
  if (alc.tipo === "nada") return { semVinculo: true as const, motivo: alc.motivo };
  const d = [7, 30].includes(dias) ? dias : 7;
  const filtroVend = alc.tipo === "meus" ? "AND l.seller_id = $3" : "";
  const params: unknown[] = [oid, d, ...(alc.tipo === "meus" ? [alc.sellerId] : [])];
  // Sem teto silencioso: agrega no banco por negócio e registro (conta tudo do período). A lista de recentes é que tem
  // limite, explícito, de 12.
  const JOE = `(h.operador LIKE 'Agente JOE%' OR h.operador = 'JOE (Meta)')`;
  const base = `FROM lead_history h JOIN leads l ON l.id = h.lead_id AND l.owner_id = h.owner_id
    WHERE h.owner_id = $1 AND h.created_at > now() - ($2 || ' days')::interval ${filtroVend} AND ${JOE}`;
  const grupos = await pool.query(`SELECT h.lead_id, h.operador, h.titulo, count(*)::int AS n, min(h.created_at) AS primeira ${base} GROUP BY h.lead_id, h.operador, h.titulo`, params);
  const contagem: Record<TipoFeito, number> = { followup: 0, mover: 0, dono: 0, remarcar: 0, nota: 0, lead_meta: 0 };
  const primeiraAcao = new Map<number, Date>();
  for (const g of grupos.rows) {
    const t = tipoDoRegistro(g.operador, g.titulo);
    if (!t) continue;
    contagem[t] += g.n;
    const p = new Date(g.primeira), atual = primeiraAcao.get(g.lead_id);
    if (!atual || p < atual) primeiraAcao.set(g.lead_id, p);
  }
  const ult = await pool.query(`SELECT h.lead_id, h.titulo, h.operador, h.created_at, l.nome, l.empresa ${base} ORDER BY h.created_at DESC LIMIT 60`, params);
  const recentes: { quando: string; tipo: TipoFeito; negocio: string; leadId: number; texto: string }[] = [];
  for (const h of ult.rows) {
    const t = tipoDoRegistro(h.operador, h.titulo);
    if (!t || recentes.length >= 12) continue;
    recentes.push({ quando: new Date(h.created_at).toISOString(), tipo: t, negocio: h.empresa || h.nome || `Negócio #${h.lead_id}`, leadId: h.lead_id, texto: String(h.titulo ?? "").slice(0, 120) });
  }
  const alertas = Number((await pool.query(`SELECT count(*)::int AS n FROM notifications WHERE owner_id = $1 AND tipo = 'risco_negocio' AND created_at > now() - ($2 || ' days')::interval
    ${alc.tipo === "meus" ? "AND seller_id = $3" : ""}`, params)).rows[0].n);
  const lembrancas = Number((await pool.query(`SELECT count(*)::int AS n FROM ia_memoria WHERE owner_id = $1 AND criado_em > now() - ($2 || ' days')::interval AND (user_id IS NULL OR user_id = $3)`,
    [oid, d, uid ?? -1])).rows[0].n);
  const ids = [...primeiraAcao.keys()];
  const neg = ids.length ? (await pool.query(`SELECT l.id, (coalesce(bl.is_won, false) OR l.estagio = 'ganho') AS ganho, coalesce(bl.is_lost, false) AS perdido,
      coalesce(l.valor, 0)::float AS valor, l.closed_at
    FROM leads l LEFT JOIN board_lists bl ON bl.id = l.list_id WHERE l.owner_id = $1 AND l.id = ANY($2::int[])`, [oid, ids])).rows : [];
  const resultado = resultadoDosTocados(neg.map((n) => ({ ganho: !!n.ganho, perdido: !!n.perdido && !n.ganho, valor: Number(n.valor) || 0,
    fechadoEm: n.closed_at ? new Date(n.closed_at) : null, primeiraAcao: primeiraAcao.get(n.id)! })));
  return {
    dias: d, recorte: alc.tipo === "todos" ? "empresa" : "seus negócios",
    feitos: (Object.keys(contagem) as TipoFeito[]).map((t) => ({ tipo: t, nome: NOME_DO_TIPO[t], n: contagem[t] })).filter((x) => x.n > 0),
    total: Object.values(contagem).reduce((a, b) => a + b, 0), alertas, lembrancas, negociosTocados: ids.length, resultado, recentes,
  };
}
