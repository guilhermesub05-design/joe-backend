// ─────────────────────────────────────────────────────────────────
// Issue #35 (pacote de coerência): o Gratuito volta como isca — a virada no banco, uma vez só.
//
// A matriz gravada (plano_recursos) é a que vale em produção; o padrão do código só entra onde ela não tem
// linha. Por isso mudar `contatos` para o Gratuito em plano-regras.ts não bastava: a linha gravada pela
// reformulação PME começa no Starter. Aqui ela ganha o Gratuito (sem tirar nenhum outro plano), e a marca
// em plataforma_ajustes impede a segunda vez — se o dono da plataforma tirar depois, fica tirado.
// ─────────────────────────────────────────────────────────────────
import { eq } from "drizzle-orm";
import { db, pool, isDatabaseConfigured, planoRecursosTable, plataformaAjustesTable } from "@workspace/db";
import { comOGratuito } from "./planos-coerencia-regras";
import { esquecerMatriz } from "./plano-banco";
import { logger } from "./logger";

export const MARCA_GRATUITO_ISCA = "gratuito_isca_35";
/** O que o Gratuito abre que a matriz PME não abria. */
export const DO_GRATUITO_NA_ISCA = ["contatos"] as const;


export async function migrarGratuitoIsca(agora = new Date()): Promise<number | null> {
  if (!isDatabaseConfigured) return null;
  const n = await db.transaction(async (tx) => {
    const [feita] = await tx.select({ chave: plataformaAjustesTable.chave }).from(plataformaAjustesTable).where(eq(plataformaAjustesTable.chave, MARCA_GRATUITO_ISCA)).limit(1);
    if (feita) return null;
    let mudou = 0;
    for (const recurso of DO_GRATUITO_NA_ISCA) {
      const [l] = await tx.select({ minimo: planoRecursosTable.minimo, planos: planoRecursosTable.planos }).from(planoRecursosTable).where(eq(planoRecursosTable.recurso, recurso)).limit(1);
      if (!l) continue; // sem linha, vale o padrão do código (já no Gratuito)
      const planos = comOGratuito(l.planos, l.minimo);
      await tx.update(planoRecursosTable).set({ minimo: "free", planos, updatedAt: agora }).where(eq(planoRecursosTable.recurso, recurso));
      mudou++;
    }
    await tx.insert(plataformaAjustesTable).values({ chave: MARCA_GRATUITO_ISCA, valor: { em: agora.toISOString(), recursos: DO_GRATUITO_NA_ISCA }, alteradoPor: "pacote de coerência (#35)" }).onConflictDoNothing();
    return mudou;
  });
  esquecerMatriz();
  if (n !== null) logger.info({ linhas: n }, "[planos] #35: os Contatos entram no Gratuito (a isca)");
  return n;
}

/**
 * Issue #35: o cliente da Carteira que veio de importação sem data de fechamento ganhou a data da importação
 * como "cliente desde". Corrige para a data original do negócio (só onde ela é anterior). Idempotente.
 */
export async function corrigirDatasDaCarteira(): Promise<number> {
  if (!isDatabaseConfigured) return 0;
  const r = await pool.query(`UPDATE cart_contas c SET ganho_em = l.data_criacao
    FROM leads l
    WHERE l.id = c.lead_id AND l.owner_id = c.owner_id AND l.importado_em IS NOT NULL AND l.closed_at IS NULL
      AND l.data_criacao IS NOT NULL AND l.data_criacao < c.ganho_em - interval '1 day'`);
  const n = r.rowCount ?? 0;
  if (n) logger.info({ contas: n }, "[carteira] #35: clientes importados com a data original do ganho");
  return n;
}
