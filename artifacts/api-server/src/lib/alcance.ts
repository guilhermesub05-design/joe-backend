// ─────────────────────────────────────────────────────────────────────────────
// O RECORTE, valendo nas rotas
//
// lib/portais.ts decide, a cada requisição, o que a pessoa enxerga DENTRO da
// empresa: a gestão (diretor, gestor e o Master Admin) vê a operação inteira;
// o vendedor vê os negócios dele. Só que essa decisão era calculada e não era
// usada por rota nenhuma: na prática, todo vendedor via, editava e excluía os
// negócios, reuniões e propostas dos colegas — e a promessa de "um espaço
// próprio" valia só na tela.
//
// Daqui sai o alcance, numa forma que as rotas aplicam direto no WHERE:
//
//   todos — a gestão: sem filtro além da empresa;
//   meus  — o vendedor ligado a um cadastro da Equipe: só o que é desse cadastro;
//   nada  — o vendedor ainda sem cadastro na Equipe: nada, com o motivo.
//
// FALHA FECHADO: papel desconhecido é tratado como vendedor, e vendedor sem
// recorte resolvido não vê nada.
// ─────────────────────────────────────────────────────────────────────────────
import type { Request } from "express";
import { eq, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { Recorte } from "./portais";

export type Alcance =
  | { tipo: "todos" }
  | { tipo: "meus"; sellerId: number }
  | { tipo: "nada"; motivo: string };

const GESTAO = new Set(["admin", "diretor", "gestor"]);
const SEM_VINCULO = "Seu login ainda não está ligado a um vendedor da Equipe. Peça ao gestor para fazer esse vínculo.";

/** Puro, para ser testado sem banco. */
export function alcanceDe(papel: string | undefined, recorte: Recorte | undefined): Alcance {
  if (papel && GESTAO.has(papel)) return { tipo: "todos" };
  if (recorte?.tipo === "meus" && Number.isSafeInteger(recorte.sellerId) && recorte.sellerId > 0) {
    return { tipo: "meus", sellerId: recorte.sellerId };
  }
  return { tipo: "nada", motivo: recorte?.tipo === "nenhum" ? recorte.motivo : SEM_VINCULO };
}

export function alcance(req: Request): Alcance {
  return alcanceDe(req.user?.role, req.recorte);
}

/**
 * A condição do alcance sobre a coluna de vendedor de uma tabela
 * (leads.seller_id, meetings.seller_id, ...). Para a gestão, undefined — que o
 * `and(...)` do Drizzle simplesmente ignora.
 */
export function condDoAlcance(a: Alcance, colunaDoVendedor: AnyPgColumn): SQL | undefined {
  if (a.tipo === "todos") return undefined;
  if (a.tipo === "meus") return eq(colunaDoVendedor, a.sellerId);
  return sql`false`;
}

/** O vendedor não escolhe o dono do que cria: é ele. A gestão escolhe. */
export function vendedorDoQueSeCria(a: Alcance, pedido: unknown): number | null {
  if (a.tipo === "meus") return a.sellerId;
  const n = Number(pedido);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
