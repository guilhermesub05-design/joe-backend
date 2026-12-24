// ─────────────────────────────────────────────────────────────────────────────
// A escada nova dos planos (melhorias-54) — a virada no banco, uma vez só
//
// Numa transação: (1) cada empresa que paga Standard, Pro ou Business guarda a
// herança do plano dela (o que ele abria antes), e cada Personalizado vivo
// guarda a base de antes (o Gratuito antigo); (2) a matriz gravada desce um
// degrau (lib/planos-m54-regras.ts); (3) a marca em plataforma_ajustes impede
// a segunda vez. Roda no boot, antes da semeadura da matriz.
// ─────────────────────────────────────────────────────────────────────────────
import { and, eq, isNull } from "drizzle-orm";
import { db, isDatabaseConfigured, planoRecursosTable, settingsTable, assinaturasTable, companiesTable, plataformaAjustesTable } from "@workspace/db";
import { RECURSOS, type Recurso } from "./plano-regras";
import { heranca, planoQueHerda, planosAntes, planosDepois, type LinhaDaMatriz } from "./planos-m54-regras";
import { esquecerMatriz } from "./plano-banco";
import { esquecerAjustes } from "./ajustes-plataforma";
import { logger } from "./logger";

export const MARCA_M54 = "planos_m54_ultra";

export async function migrarPlanosM54(agora = new Date()): Promise<{ herdeiros: number; linhas: number } | null> {
  if (!isDatabaseConfigured) return null;
  const r = await db.transaction(async (tx) => {
    const [feita] = await tx.select({ chave: plataformaAjustesTable.chave }).from(plataformaAjustesTable).where(eq(plataformaAjustesTable.chave, MARCA_M54)).limit(1);
    if (feita) return null;
    const linhas = await tx.select({ recurso: planoRecursosTable.recurso, minimo: planoRecursosTable.minimo, planos: planoRecursosTable.planos }).from(planoRecursosTable);
    const mapa = new Map<string, LinhaDaMatriz>(linhas.map((l) => [l.recurso, l as LinhaDaMatriz]));

    // 1) A herança: o plano contratado é a linha mais nova de settings de cada empresa.
    const configs = await tx.select({ id: settingsTable.id, ownerId: settingsTable.ownerId, plan: settingsTable.plan }).from(settingsTable);
    const contratado = new Map<number, { id: number; plan: string | null }>();
    for (const c of configs) {
      if (c.ownerId == null) continue;
      const x = contratado.get(c.ownerId);
      if (!x || c.id > x.id) contratado.set(c.ownerId, { id: c.id, plan: c.plan });
    }
    const desde = agora.toISOString().slice(0, 10);
    const herancas = new Map<number, object>();
    for (const [dono, c] of contratado) {
      const plano = planoQueHerda(c.plan);
      if (!plano) continue;
      herancas.set(dono, { plano, ...heranca(plano, mapa), desde });
    }
    const pers = await tx.select({ empresaId: assinaturasTable.empresaId, status: assinaturasTable.status, planoAte: assinaturasTable.planoAte })
      .from(assinaturasTable).where(eq(assinaturasTable.plano, "personalizado"));
    for (const a of pers) {
      const vale = a.status === "ativa" || a.status === "atrasada" || (a.status === "cancelada" && !!a.planoAte && a.planoAte.getTime() > agora.getTime());
      if (!vale || herancas.has(a.empresaId)) continue;
      herancas.set(a.empresaId, { plano: "free", personalizado: true, ...heranca("free", mapa), desde });
    }
    let herdeiros = 0;
    for (const [dono, h] of herancas) {
      const feitas = await tx.update(companiesTable).set({ herdado: h }).where(and(eq(companiesTable.id, dono), isNull(companiesTable.herdado))).returning({ id: companiesTable.id });
      herdeiros += feitas.length;
    }

    // 2) A matriz desce um degrau (toda linha vira chave por plano).
    let n = 0;
    for (const recurso of Object.keys(RECURSOS) as Recurso[]) {
      const planos = planosDepois(recurso, planosAntes(recurso, mapa.get(recurso)));
      const minimo = planos[0] ?? "ultra";
      await tx.insert(planoRecursosTable).values({ recurso, minimo, planos })
        .onConflictDoUpdate({ target: planoRecursosTable.recurso, set: { minimo, planos, updatedAt: agora } });
      n++;
    }

    // 3) A marca, com a matriz de antes guardada (para voltar à melhorias-53, se um dia precisar).
    const matrizAntes = linhas.map((l) => ({ recurso: l.recurso, minimo: l.minimo, planos: l.planos ?? null }));
    await tx.insert(plataformaAjustesTable).values({ chave: MARCA_M54, valor: { em: agora.toISOString(), herdeiros, linhas: n, matriz_antes: matrizAntes }, alteradoPor: "melhorias-54" })
      .onConflictDoNothing();
    return { herdeiros, linhas: n };
  });
  esquecerMatriz();
  esquecerAjustes();
  if (r) logger.info(r, "[planos] escada nova (melhorias-54): a matriz desceu um degrau e quem já assinava mantém o que tinha");
  return r;
}
