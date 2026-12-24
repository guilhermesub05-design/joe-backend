// melhorias-81: grava e lê o que o JOE fez com cada mensagem que chegou no WhatsApp (ver decisoes-regras.ts).
// Gravar nunca derruba o funil: se falhar, só fica o aviso no log.
import { desc, eq } from "drizzle-orm";
import { db, pool, funilDecisoesTable } from "@workspace/db";
import { logger } from "../logger";
import { finalDoTelefone, descreverDecisao, type Motivo } from "./decisoes-regras";

const GUARDA_POR_EMPRESA = 40;

export async function anotarDecisao(
  ownerId: number,
  d: { telefone: string; nome?: string | null; leadId?: number | null; motivo: Motivo; detalhe?: string | null },
): Promise<void> {
  try {
    await db.insert(funilDecisoesTable).values({
      ownerId, telefoneFinal: finalDoTelefone(d.telefone), nome: d.nome ? String(d.nome).slice(0, 120) : null,
      leadId: d.leadId ?? null, motivo: d.motivo, detalhe: d.detalhe ? String(d.detalhe).slice(0, 300) : null,
    });
    await pool.query(
      `DELETE FROM funil_decisoes WHERE owner_id = $1 AND id NOT IN (SELECT id FROM funil_decisoes WHERE owner_id = $1 ORDER BY id DESC LIMIT $2)`,
      [ownerId, GUARDA_POR_EMPRESA],
    );
  } catch (err) {
    logger.warn({ ownerId, motivo: d.motivo, msg: (err as Error)?.message }, "[funil] não consegui anotar a decisão da mensagem");
  }
}

export async function ultimasDecisoes(ownerId: number, n = 15) {
  const linhas = await db.select().from(funilDecisoesTable).where(eq(funilDecisoesTable.ownerId, ownerId))
    .orderBy(desc(funilDecisoesTable.id)).limit(n);
  return linhas.map((l) => ({
    quando: l.criadoEm, nome: l.nome, telefone_final: l.telefoneFinal, lead_id: l.leadId, motivo: l.motivo,
    ...descreverDecisao(l.motivo, l.detalhe),
  }));
}
