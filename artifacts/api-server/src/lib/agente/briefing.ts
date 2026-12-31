// Rodada 2 do Jarvis: a leitura do briefing (por empresa e usuário, uma foto por dia) e o alerta de risco (uma vez
// por negócio e por entrada em risco), no banco.
import { and, eq } from "drizzle-orm";
import { db, pool, leadsTable, boardListsTable } from "@workspace/db";
import { logger } from "../logger";
import { negocioOperacional } from "../operacional";
import { notificar } from "../push";
import { carregarContextoVivo } from "./contexto-vivo";
import { fotoDoBriefing, valorRelevante, mudancasDeRisco, textoDoAlerta, type FotoDoBriefing } from "./briefing-regras";

export async function lerLeitura(oid: number, uid: number): Promise<{ dia: string; foto: FotoDoBriefing; lidoEm: Date } | null> {
  const r = await pool.query(`SELECT dia, foto, lido_em FROM ia_briefing_leitura WHERE owner_id = $1 AND user_id = $2`, [oid, uid]).catch(() => null);
  const l = r?.rows[0];
  return l ? { dia: l.dia, foto: l.foto as FotoDoBriefing, lidoEm: new Date(l.lido_em) } : null;
}
export async function gravarLeitura(oid: number, uid: number, foto: FotoDoBriefing): Promise<void> {
  await pool.query(`INSERT INTO ia_briefing_leitura (owner_id, user_id, dia, foto, lido_em) VALUES ($1, $2, $3, $4, now())
    ON CONFLICT (owner_id, user_id) DO UPDATE SET dia = EXCLUDED.dia, foto = EXCLUDED.foto, lido_em = now()`, [oid, uid, foto.dia, JSON.stringify(foto)]);
}

/**
 * O alerta de risco da empresa: negócio de valor relevante que ENTRA em risco gera um aviso no sino (e no celular)
 * para o dono e para a gestão — uma vez por entrada. Quem sai do risco fica livre para alertar numa próxima entrada.
 * Na primeira vez de uma empresa, o que já estava em risco é só registrado (não entrou agora: seriam dezenas de avisos).
 */
export async function alertarRiscos(oid: number, agora: Date = new Date()): Promise<number> {
  const d = await carregarContextoVivo(oid, { tipo: "todos" }, agora);
  if (d.tipo !== "ok") return 0;
  const f = fotoDoBriefing(d, agora);
  const abertas = await db.select({ id: boardListsTable.id }).from(boardListsTable)
    .where(and(eq(boardListsTable.ownerId, oid), eq(boardListsTable.isWon, false), eq(boardListsTable.isLost, false)));
  const ids = new Set(abertas.map((a) => a.id));
  const valores = (await db.select({ valor: leadsTable.valor, listId: leadsTable.listId }).from(leadsTable).where(and(eq(leadsTable.ownerId, oid), negocioOperacional)))
    .filter((l) => l.listId != null && ids.has(l.listId)).map((l) => parseFloat(String(l.valor)) || 0);
  const limiar = valorRelevante(valores);
  const emRisco = f.risco.filter((r) => r.valor >= limiar);
  const antes = await pool.query(`SELECT lead_id, ativo FROM ia_alerta_risco WHERE owner_id = $1`, [oid]);
  const primeiraVez = antes.rows.length === 0;
  const { entraram, sairam } = mudancasDeRisco(emRisco.map((r) => r.id), antes.rows.filter((r) => r.ativo).map((r) => Number(r.lead_id)));
  if (sairam.length) await pool.query(`UPDATE ia_alerta_risco SET ativo = false WHERE owner_id = $1 AND lead_id = ANY($2::int[])`, [oid, sairam]);
  let avisos = 0;
  const vendedor = new Map(d.metricas.por_vendedor.filter((v) => v.id != null).map((v) => [v.nome, v.id as number]));
  for (const id of entraram) {
    const r = emRisco.find((x) => x.id === id)!;
    // A entrada é "reivindicada" no banco: com dois processos no ar, só quem gravar a entrada manda o aviso.
    const ganhou = await pool.query(`INSERT INTO ia_alerta_risco (owner_id, lead_id, ativo, entrou_em) VALUES ($1, $2, true, now())
      ON CONFLICT (owner_id, lead_id) DO UPDATE SET ativo = true, entrou_em = now() WHERE ia_alerta_risco.ativo = false RETURNING lead_id`, [oid, id]);
    if (primeiraVez || !ganhou.rowCount) continue;
    const t = textoDoAlerta(r);
    await notificar({ empresaId: oid, sellerId: vendedor.get(r.dono) ?? null, tambemGestao: true, tipo: "risco_negocio", titulo: t.titulo, mensagem: t.mensagem, dados: { aba: "kanban", lead: id } })
      .catch((err) => logger.warn({ err: (err as Error)?.message, oid, id }, "[jarvis] o alerta de risco não foi"));
    avisos++;
  }
  if (primeiraVez && entraram.length) logger.info({ oid, n: entraram.length }, "[jarvis] primeira leitura de risco da empresa: registrado sem avisar");
  return avisos;
}

let relogio: ReturnType<typeof setInterval> | null = null;
/** De hora em hora, as empresas com negócios movimentados nos últimos 120 dias. */
export function ligarAlertasDeRisco(): void {
  if (relogio) return;
  const rodar = async () => {
    const r = await pool.query(`SELECT DISTINCT owner_id FROM leads WHERE updated_at > now() - interval '120 days' AND owner_id IS NOT NULL LIMIT 2000`).catch(() => null);
    for (const row of r?.rows ?? []) await alertarRiscos(Number(row.owner_id)).catch((err) => logger.warn({ err: (err as Error)?.message, oid: row.owner_id }, "[jarvis] varredura de risco falhou"));
  };
  setTimeout(() => void rodar(), 5 * 60_000).unref?.();
  relogio = setInterval(() => void rodar(), 60 * 60_000);
  relogio.unref?.();
}
