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
import { comOGratuito, MUDANCAS_DA_GRADE, perdasDaGrade, planosDaGrade } from "./planos-coerencia-regras";
import { inArray } from "drizzle-orm";
import { assinaturasTable, companiesTable } from "@workspace/db";
import { PLANOS, COTAS, type Plano } from "./plano-regras";
import { TOKENS_POR_PLANO } from "./ia-carteira-regras";
import { juntarHerancas } from "./planos-pme-regras";
import { lerHerdado } from "./licenca-sob-medida";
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

export const MARCA_GRADE_ENXUTA = "grade_enxuta_37";

/**
 * Grade enxuta (#37), uma vez só: na matriz gravada, o agente (funil) passa a começar no Essential e as campanhas
 * (b2bai) no Pro. Quem PAGA um plano que perde uma funcionalidade guarda a herança dela (a mesma regra da PME).
 */
export async function migrarGradeEnxuta(agora = new Date()): Promise<{ linhas: number; herdeiros: number } | null> {
  if (!isDatabaseConfigured) return null;
  const r = await db.transaction(async (tx) => {
    const [feita] = await tx.select({ chave: plataformaAjustesTable.chave }).from(plataformaAjustesTable).where(eq(plataformaAjustesTable.chave, MARCA_GRADE_ENXUTA)).limit(1);
    if (feita) return null;
    const linhas = await tx.select({ recurso: planoRecursosTable.recurso, minimo: planoRecursosTable.minimo, planos: planoRecursosTable.planos }).from(planoRecursosTable);
    const antes = new Map<string, string[]>();
    for (const l of linhas) antes.set(l.recurso, Array.isArray(l.planos) ? l.planos : PLANOS.slice(Math.max(0, PLANOS.indexOf(l.minimo as Plano))));
    const perdas = perdasDaGrade(antes);
    let herdeiros = 0;
    const desde = agora.toISOString().slice(0, 10);
    const pagantes = await tx.select({ empresaId: assinaturasTable.empresaId, plano: assinaturasTable.plano, status: assinaturasTable.status, planoAte: assinaturasTable.planoAte })
      .from(assinaturasTable).where(inArray(assinaturasTable.status, ["ativa", "atrasada", "cancelada"]));
    for (const a of pagantes) {
      const perde = perdas[a.plano as Plano];
      const vale = a.status !== "cancelada" || (!!a.planoAte && a.planoAte.getTime() > agora.getTime());
      if (!perde?.length || !vale) continue;
      const [emp] = await tx.select({ herdado: companiesTable.herdado }).from(companiesTable).where(eq(companiesTable.id, a.empresaId)).limit(1);
      if (!emp) continue;
      const plano = a.plano as Exclude<Plano, "free">;
      const h = juntarHerancas(lerHerdado(emp.herdado), { plano, recursos: perde, cotas: { ...COTAS[plano] }, tokens: TOKENS_POR_PLANO[plano], desde });
      await tx.update(companiesTable).set({ herdado: h }).where(eq(companiesTable.id, a.empresaId));
      herdeiros++;
    }
    let n = 0;
    for (const [recurso, minimo] of Object.entries(MUDANCAS_DA_GRADE)) {
      const planos = planosDaGrade(minimo);
      await tx.insert(planoRecursosTable).values({ recurso, minimo, planos })
        .onConflictDoUpdate({ target: planoRecursosTable.recurso, set: { minimo, planos, updatedAt: agora } });
      n++;
    }
    await tx.insert(plataformaAjustesTable).values({ chave: MARCA_GRADE_ENXUTA, valor: { em: agora.toISOString(), herdeiros, mudancas: MUDANCAS_DA_GRADE, antes: Object.fromEntries([...antes].filter(([k]) => k in MUDANCAS_DA_GRADE)) }, alteradoPor: "grade enxuta (#37)" }).onConflictDoNothing();
    return { linhas: n, herdeiros };
  });
  esquecerMatriz();
  if (r) logger.info(r, "[planos] #37: grade enxuta — o agente no Essential, as campanhas no Pro (quem já paga mantém o que tinha)");
  return r;
}
