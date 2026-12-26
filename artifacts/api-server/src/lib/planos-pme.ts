// ─────────────────────────────────────────────────────────────────
// A reformulação PME dos planos (#17) — a virada no banco, uma vez só.
//
// Numa transação: (1) quem paga um plano fechado (assinatura ativa ou em
// atraso, ou cancelada ainda no período pago) guarda a herança do que o plano
// abria; (2) a matriz gravada passa à tabela PME (cada linha vira chave por
// plano, com as duas funcionalidades novas); (3) a marca em plataforma_ajustes,
// com a matriz de antes, impede a segunda vez. Roda no boot, depois da m54.
// ─────────────────────────────────────────────────────────────────
import { eq, inArray } from "drizzle-orm";
import { db, isDatabaseConfigured, planoRecursosTable, assinaturasTable, companiesTable, plataformaAjustesTable } from "@workspace/db";
import { RECURSOS, MATRIZ_PADRAO, planosDoRecurso, type Recurso } from "./plano-regras";
import { herancaDaPme, juntarHerancas, planoQueHerdaNaPme, type LinhaDaMatriz } from "./planos-pme-regras";
import { lerHerdado } from "./licenca-sob-medida";
import { esquecerMatriz } from "./plano-banco";
import { esquecerAjustes } from "./ajustes-plataforma";
import { logger } from "./logger";
import { tabelaEmVigor, type TabelaDePrecos } from "./cobranca-regras";
import { guardarTabelaAnterior } from "./planos-config";

/** A tabela 2027 (#17, melhorias-118): entra no histórico para quem assinava por ela ir ao preço PME na próxima cobrança. */
export const MENSAL_2027 = { standard: 99, pro: 397, business: 697, ultra: 1197, personalizado: 249 } as const;
export function tabela2027(base: TabelaDePrecos = tabelaEmVigor()): TabelaDePrecos {
  return { ...base, mensal: { ...base.mensal, ...MENSAL_2027 } };
}

export const MARCA_PME = "planos_pme_2027";

export async function migrarPlanosPme(agora = new Date()): Promise<{ herdeiros: number; linhas: number } | null> {
  if (!isDatabaseConfigured) return null;
  const r = await db.transaction(async (tx) => {
    const [feita] = await tx.select({ chave: plataformaAjustesTable.chave }).from(plataformaAjustesTable).where(eq(plataformaAjustesTable.chave, MARCA_PME)).limit(1);
    if (feita) return null;
    const linhas = await tx.select({ recurso: planoRecursosTable.recurso, minimo: planoRecursosTable.minimo, planos: planoRecursosTable.planos }).from(planoRecursosTable);
    const mapa = new Map<string, LinhaDaMatriz>(linhas.map((l) => [l.recurso, l as LinhaDaMatriz]));

    // 1) A herança de quem paga.
    const desde = agora.toISOString().slice(0, 10);
    const pagantes = await tx.select({ empresaId: assinaturasTable.empresaId, plano: assinaturasTable.plano, status: assinaturasTable.status, planoAte: assinaturasTable.planoAte })
      .from(assinaturasTable).where(inArray(assinaturasTable.status, ["ativa", "atrasada", "cancelada"]));
    let herdeiros = 0;
    for (const a of pagantes) {
      const plano = planoQueHerdaNaPme(a.plano);
      const vale = a.status !== "cancelada" || (!!a.planoAte && a.planoAte.getTime() > agora.getTime());
      if (!plano || !vale) continue;
      const [emp] = await tx.select({ herdado: companiesTable.herdado }).from(companiesTable).where(eq(companiesTable.id, a.empresaId)).limit(1);
      if (!emp) continue;
      const h = juntarHerancas(lerHerdado(emp.herdado), herancaDaPme(plano, mapa, desde));
      await tx.update(companiesTable).set({ herdado: h }).where(eq(companiesTable.id, a.empresaId));
      herdeiros++;
    }

    // 2) A matriz passa à tabela PME (toda linha vira chave por plano).
    let n = 0;
    for (const recurso of Object.keys(RECURSOS) as Recurso[]) {
      const planos = planosDoRecurso(recurso, MATRIZ_PADRAO);
      const minimo = planos[0] ?? "ultra";
      await tx.insert(planoRecursosTable).values({ recurso, minimo, planos })
        .onConflictDoUpdate({ target: planoRecursosTable.recurso, set: { minimo, planos, updatedAt: agora } });
      n++;
    }

    // 3) A marca, com a matriz de antes (para voltar, se um dia precisar).
    const matrizAntes = linhas.map((l) => ({ recurso: l.recurso, minimo: l.minimo, planos: l.planos ?? null }));
    await tx.insert(plataformaAjustesTable).values({ chave: MARCA_PME, valor: { em: agora.toISOString(), herdeiros, linhas: n, matriz_antes: matrizAntes }, alteradoPor: "reformulação PME (#17)" })
      .onConflictDoNothing();
    return { herdeiros, linhas: n };
  });
  esquecerMatriz();
  esquecerAjustes();
  // 4) A tabela de antes no histórico (fora da transação: o histórico tem a sua própria gravação).
  if (r) await guardarTabelaAnterior(tabela2027(), "reformulação PME (#17)").catch((e) => logger.warn({ err: String(e) }, "[planos] não guardei a tabela 2027 no histórico"));
  if (r) logger.info(r, "[planos] reformulação PME (#17): a matriz passou à tabela nova e quem já pagava mantém o que tinha");
  return r;
}
