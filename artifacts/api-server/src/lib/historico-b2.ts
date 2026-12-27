// ─────────────────────────────────────────────────────────────────
// Issue #4 (B2) — a correção dos dados já importados, uma vez só.
//
// Numa transação: (1) o que veio de importação ganha a marca "importado"
// (o lote, a origem externa, a origem "Planilha" ou o histórico "Importado de
// planilha"); (2) o importado ainda aberto com a data de mais de 180 dias vai
// para o Histórico, com o motivo "b2_boot" (é por ele que o Command Center
// desfaz); (3) a marca em plataforma_ajustes impede a segunda vez. Nada é
// apagado. Cada empresa tocada ganha uma linha na auditoria.
// ─────────────────────────────────────────────────────────────────
import { sql, eq } from "drizzle-orm";
import { db, isDatabaseConfigured, plataformaAjustesTable, auditLogsTable } from "@workspace/db";
import { DIAS_PARA_HISTORICO, MOTIVO } from "./historico-regras";
import { esquecerAjustes } from "./ajustes-plataforma";
import { logger } from "./logger";

export const MARCA_B2 = "historico_b2";
export type MarcaB2 = { em: string; marcados: number; arquivados: number; empresas: number; desfeito_em?: string | null; desfeitos?: number };

export async function migrarHistoricoB2(agora = new Date()): Promise<MarcaB2 | null> {
  if (!isDatabaseConfigured) return null;
  const r = await db.transaction(async (tx) => {
    const [feita] = await tx.select({ chave: plataformaAjustesTable.chave }).from(plataformaAjustesTable).where(eq(plataformaAjustesTable.chave, MARCA_B2)).limit(1);
    if (feita) return null;
    const marcados = await tx.execute(sql`
      UPDATE leads l SET importado_em = COALESCE(l.importado_em, l.data_criacao)
      WHERE l.importado_em IS NULL AND (
        l.importacao_id IS NOT NULL OR l.externo_origem IS NOT NULL OR l.origem = 'Planilha'
        OR EXISTS (SELECT 1 FROM lead_history h WHERE h.lead_id = l.id AND h.owner_id = l.owner_id AND h.descricao = 'Importado de planilha'))
      RETURNING l.id`);
    const arquivados = await tx.execute(sql`
      UPDATE leads l SET arquivado_em = ${agora.toISOString()}::timestamptz, arquivado_motivo = ${MOTIVO.boot}
      WHERE l.importado_em IS NOT NULL AND l.arquivado_em IS NULL AND l.closed_at IS NULL
        AND l.data_criacao < ${agora.toISOString()}::timestamptz - make_interval(days => ${DIAS_PARA_HISTORICO})
        AND ((l.list_id IS NULL AND l.estagio <> 'ganho')
          OR l.list_id IN (SELECT b.id FROM board_lists b WHERE b.owner_id = l.owner_id AND NOT b.is_won AND NOT b.is_lost))
      RETURNING l.owner_id`);
    const porEmpresa = new Map<number, number>();
    for (const row of arquivados.rows as { owner_id: number }[]) porEmpresa.set(Number(row.owner_id), (porEmpresa.get(Number(row.owner_id)) ?? 0) + 1);
    if (porEmpresa.size) {
      await tx.insert(auditLogsTable).values([...porEmpresa].map(([ownerId, n]) => ({
        ownerId, operador: "JOE (correção B2)", evento: "HISTORICO_ARQUIVADO",
        detalhes: `${n} negócio(s) importado(s) ainda aberto(s), com mais de ${DIAS_PARA_HISTORICO} dias, foram para o Histórico. Nada foi apagado: Kanban › Histórico › Desarquivar.`,
      })));
    }
    const marca: MarcaB2 = { em: agora.toISOString(), marcados: marcados.rows.length, arquivados: arquivados.rows.length, empresas: porEmpresa.size, desfeito_em: null };
    await tx.insert(plataformaAjustesTable).values({ chave: MARCA_B2, valor: marca as never, alteradoPor: "correção B2 (#4)" }).onConflictDoNothing();
    return marca;
  });
  esquecerAjustes();
  if (r) logger.info(r, "[historico] correção B2 (#4): o importado aberto e antigo foi para o Histórico");
  return r;
}

/** Desfaz a correção B2 (Command Center): o que ela arquivou e ninguém desarquivou volta às métricas. */
export async function desfazerHistoricoB2(quem: string, agora = new Date()): Promise<number> {
  return db.transaction(async (tx) => {
    const voltaram = await tx.execute(sql`
      UPDATE leads SET arquivado_em = NULL, arquivado_motivo = NULL
      WHERE arquivado_motivo = ${MOTIVO.boot} AND arquivado_em IS NOT NULL RETURNING owner_id`);
    const porEmpresa = new Map<number, number>();
    for (const row of voltaram.rows as { owner_id: number }[]) porEmpresa.set(Number(row.owner_id), (porEmpresa.get(Number(row.owner_id)) ?? 0) + 1);
    if (porEmpresa.size) {
      await tx.insert(auditLogsTable).values([...porEmpresa].map(([ownerId, n]) => ({
        ownerId, operador: quem, evento: "HISTORICO_DESARQUIVADO", detalhes: `A correção B2 foi desfeita pelo Command Center: ${n} negócio(s) voltaram ao funil.`,
      })));
    }
    await tx.execute(sql`
      UPDATE plataforma_ajustes SET valor = valor || jsonb_build_object('desfeito_em', ${agora.toISOString()}::text, 'desfeitos', ${voltaram.rows.length}::int)
      WHERE chave = ${MARCA_B2}`);
    esquecerAjustes();
    return voltaram.rows.length;
  });
}
