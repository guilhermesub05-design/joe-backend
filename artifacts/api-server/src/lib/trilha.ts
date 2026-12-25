// ─────────────────────────────────────────────────────────────────────────────
// A trilha de auditoria financeira: gravar e ler (as regras em trilha-regras.ts)
//
// GRAVAR só dentro de uma transação, e na MESMA transação da ação: se a linha
// da trilha não grava, o pagamento também não acontece. Nenhum centavo sai do
// caixa sem o registro de quem apertou o botão.
//
// A corrente de cada empresa é uma fila: a trava (pg_advisory_xact_lock) faz
// duas ações ao mesmo tempo esperarem uma pela outra — cada uma lê o último
// selo, calcula o seu e grava. O índice único (owner_id, seq) é a segunda
// garantia: nunca duas linhas no mesmo lugar da corrente.
// ─────────────────────────────────────────────────────────────────────────────
import type { Request } from "express";
import { asc, desc, eq, and, gt, sql } from "drizzle-orm";
import { db, finTrilhaTable, type FinTrilha } from "@workspace/db";
import {
  GENESE, hashDoRegistro, paraJson, textoLimpo, ipDoPedido, conferirCadeia,
  type AcaoDaTrilha, type ConteudoDoRegistro, type LinhaGravada, type Elo,
} from "./trilha-regras";

/** O executor de uma transação do Drizzle (o "tx" de db.transaction). */
export type Transacao = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** A trava de cada corrente: o par (este número, owner_id). */
const TRAVA_DA_TRILHA = 0x46494e54; // "FINT"

export type NovoRegistro = {
  acao: AcaoDaTrilha;
  /** A frase da linha do tempo, depois do nome de quem fez: "pagou a conta “Luz” — R$ 850,00". */
  descricao: string;
  alvoTipo?: "lancamento" | "recebedor" | "caixa" | "relatorio" | null;
  alvoId?: number | null;
  valorCentavos?: number | null;
  alerta?: boolean;
  antes?: unknown;
  depois?: unknown;
};

/** Quem fez, de onde: o login da sessão (não o que veio no corpo do pedido). */
export function autorDoPedido(req: Request) {
  return {
    userId: req.user?.userId ?? null,
    userNome: textoLimpo(req.user?.name) || "Sistema",
    userEmail: req.user?.email ? textoLimpo(req.user.email) : null,
    userPapel: req.user?.role ?? null,
    ipAddress: ipDoPedido({ remoto: req.socket?.remoteAddress ?? null, encaminhado: req.headers["x-forwarded-for"] }),
  };
}

export async function registrarNaTrilha(tx: Transacao, req: Request, oid: number, r: NovoRegistro): Promise<FinTrilha> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${TRAVA_DA_TRILHA}::int, ${oid}::int)`);
  const [ultimo] = await tx.select({ seq: finTrilhaTable.seq, hash: finTrilhaTable.hash }).from(finTrilhaTable)
    .where(eq(finTrilhaTable.ownerId, oid)).orderBy(desc(finTrilhaTable.seq)).limit(1);
  const agora = new Date();
  const conteudo: ConteudoDoRegistro = {
    ownerId: oid,
    seq: (ultimo?.seq ?? 0) + 1,
    timestamp: agora.toISOString(),
    ...autorDoPedido(req),
    actionType: r.acao,
    alvoTipo: r.alvoTipo ?? null,
    alvoId: r.alvoId ?? null,
    descricao: textoLimpo(r.descricao),
    valorCentavos: r.valorCentavos ?? null,
    alerta: r.alerta === true,
    oldValue: paraJson(r.antes),
    newValue: paraJson(r.depois),
  };
  const hashAnterior = ultimo?.hash ?? GENESE;
  const hash = hashDoRegistro(hashAnterior, conteudo);
  const [linha] = await tx.insert(finTrilhaTable).values({
    ...conteudo, timestamp: agora, oldValue: conteudo.oldValue as object | null, newValue: conteudo.newValue as object | null, hashAnterior, hash,
  }).returning();
  return linha!;
}

/** Uma linha do banco no formato que o selo confere. */
export function linhaGravada(l: FinTrilha): LinhaGravada {
  return {
    ownerId: l.ownerId, seq: l.seq, timestamp: l.timestamp.toISOString(),
    userId: l.userId, userNome: l.userNome, userEmail: l.userEmail, userPapel: l.userPapel, ipAddress: l.ipAddress,
    actionType: l.actionType, alvoTipo: l.alvoTipo, alvoId: l.alvoId, descricao: l.descricao,
    valorCentavos: l.valorCentavos === null ? null : Number(l.valorCentavos), alerta: l.alerta,
    oldValue: l.oldValue ?? null, newValue: l.newValue ?? null,
    hashAnterior: l.hashAnterior, hash: l.hash,
  };
}

const LOTE = 2000;

/**
 * Confere a corrente inteira da empresa, em lotes. Devolve quantas linhas há,
 * a última (o "selo" atual) e, se quebrou, onde e por quê.
 */
export async function conferirTrilha(oid: number) {
  let anterior: Elo | null = null;
  let total = 0;
  for (;;) {
    const lote = await db.select().from(finTrilhaTable)
      .where(and(eq(finTrilhaTable.ownerId, oid), gt(finTrilhaTable.seq, anterior?.seq ?? 0)))
      .orderBy(asc(finTrilhaTable.seq)).limit(LOTE);
    if (!lote.length) break;
    const c = conferirCadeia(lote.map(linhaGravada), anterior);
    total += c.conferidas;
    if (!c.ok) return { ok: false as const, total: await contar(oid), conferidas: total, seq: c.seq, motivo: c.motivo, ultimo: anterior };
    anterior = c.ultimo;
    if (lote.length < LOTE) break;
  }
  return { ok: true as const, total, conferidas: total, seq: null, motivo: null, ultimo: anterior };
}

async function contar(oid: number): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(finTrilhaTable).where(eq(finTrilhaTable.ownerId, oid));
  return Number(r?.n ?? 0);
}
