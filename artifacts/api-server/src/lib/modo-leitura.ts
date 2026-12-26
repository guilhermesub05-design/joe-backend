// A porta do modo leitura (issue #17): depois do teste do cadastro, sem assinatura, só leitura.
import type { Request, Response, NextFunction } from "express";
import { and, eq, inArray } from "drizzle-orm";
import { db, planoTestesTable, assinaturasTable, settingsTable } from "@workspace/db";
import { emModoLeitura, liberadoNaLeitura, RECADO_DA_LEITURA } from "./modo-leitura-regras";

const VALIDADE_MS = 30_000;
const guardado = new Map<number, { em: number; leitura: boolean }>();
export function esquecerModoLeitura(empresa?: number): void { if (empresa === undefined) guardado.clear(); else guardado.delete(empresa); }

export async function empresaEmModoLeitura(empresa: number, agora = new Date()): Promise<boolean> {
  const g = guardado.get(empresa);
  if (g && agora.getTime() - g.em < VALIDADE_MS) return g.leitura;
  const [[cfg], testes, assinaturas] = await Promise.all([
    db.select({ plan: settingsTable.plan }).from(settingsTable).where(eq(settingsTable.ownerId, empresa)).limit(1),
    db.select({ origem: planoTestesTable.origem, expiraEm: planoTestesTable.expiraEm, encerradoEm: planoTestesTable.encerradoEm }).from(planoTestesTable).where(eq(planoTestesTable.ownerId, empresa)),
    db.select({ id: assinaturasTable.id }).from(assinaturasTable)
      .where(and(eq(assinaturasTable.empresaId, empresa), inArray(assinaturasTable.status, ["ativa", "atrasada"]))).limit(1),
  ]);
  const leitura = emModoLeitura({
    contratado: cfg?.plan ?? "free", assinaturaValendo: assinaturas.length > 0,
    testes: testes.map((t) => ({ origem: t.origem, expiraEm: new Date(t.expiraEm as unknown as string), encerradoEm: t.encerradoEm ? new Date(t.encerradoEm as unknown as string) : null })),
    agora,
  });
  guardado.set(empresa, { em: agora.getTime(), leitura });
  return leitura;
}

export function portaDoModoLeitura() {
  return async function (req: Request, res: Response, next: NextFunction): Promise<void> {
    if (req.user?.role === "admin" || liberadoNaLeitura(req.method, req.originalUrl || req.url)) { next(); return; }
    const empresa = req.ownerId ?? 0;
    if (!empresa) { next(); return; }
    try {
      if (await empresaEmModoLeitura(empresa)) { res.status(402).json({ error: RECADO_DA_LEITURA, modo_leitura: true }); return; }
    } catch { /* leitura falhou: não trava o trabalho de ninguém */ }
    next();
  };
}
