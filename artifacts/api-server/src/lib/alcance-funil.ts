// ─────────────────────────────────────────────────────────────────────────────
// O alcance no Funil de Vendas automático
//
// O mesmo recorte do Kanban (lib/alcance.ts), aplicado às conversas do funil,
// com uma diferença que é o funil funcionando: a conversa que ainda não é de
// ninguém (sem vendedor atribuído e com o negócio sem dono) fica numa FILA que
// todo vendedor com o módulo enxerga — é de lá que alguém assume o lead
// quente no handoff. Assumiu, a conversa passa a ser dele e só dele.
//
//   gestão   — todas as conversas da empresa;
//   vendedor — as atribuídas a ele, as de negócios dele, e a fila sem dono;
//   sem vínculo com a Equipe — nenhuma.
//
// E a junção com o negócio presa à empresa dos DOIS lados: uma linha do funil
// que apontasse para o lead de outro cliente (era possível criar uma até
// outubro/2026, ver garantirFunilLead) não traz nome nem telefone de ninguém.
// ─────────────────────────────────────────────────────────────────────────────
import type { Request } from "express";
import { and, eq, isNull, or, sql, type SQL } from "drizzle-orm";
import { db, funilLeadsTable, leadsTable } from "@workspace/db";
import { ownerId } from "./tenant";
import { alcance, type Alcance } from "./alcance";

export function condDoFunilPara(a: Alcance): SQL | undefined {
  if (a.tipo === "todos") return undefined;
  if (a.tipo === "nada") return sql`false`;
  return or(
    eq(funilLeadsTable.assignedSellerId, a.sellerId),
    eq(leadsTable.sellerId, a.sellerId),
    and(isNull(funilLeadsTable.assignedSellerId), isNull(leadsTable.sellerId)),
  );
}

export function condDoFunil(req: Request): SQL | undefined {
  return condDoFunilPara(alcance(req));
}

/** funil_leads ⨝ leads, com o lead da MESMA empresa da linha do funil. */
export function juncaoDoNegocio(): SQL {
  return and(eq(funilLeadsTable.leadId, leadsTable.id), eq(leadsTable.ownerId, funilLeadsTable.ownerId))!;
}

/** A conversa é desta empresa e está no alcance dado? Falha fechado. */
export async function conversaNoAlcance(id: number | null, empresa: number, a: Alcance): Promise<boolean> {
  if (id === null || !Number.isSafeInteger(id) || id <= 0) return false;
  if (!Number.isSafeInteger(empresa) || empresa <= 0) return false;
  try {
    const [r] = await db
      .select({ id: funilLeadsTable.id })
      .from(funilLeadsTable)
      .innerJoin(leadsTable, juncaoDoNegocio())
      .where(and(eq(funilLeadsTable.id, id), eq(funilLeadsTable.ownerId, empresa), condDoFunilPara(a)))
      .limit(1);
    return !!r;
  } catch {
    return false;
  }
}

/** Esta conversa do funil é da empresa da requisição e está no alcance de quem pede? */
export function funilAlcancavel(req: Request, id: number | null): Promise<boolean> {
  return conversaNoAlcance(id, ownerId(req), alcance(req));
}
