// ─────────────────────────────────────────────────────────────────────────────
// O banco de produção visto de um computador (as regras em ambiente-regras.ts)
//
//   · anotarDominioPublico: o servidor que atende um domínio de verdade anota,
//     no máximo a cada 10 minutos, "este banco atende joeapp.com.br";
//   · bancoDeProducaoVistoDaqui: para um pedido do próprio computador
//     (localhost, sem proxy), devolve essa anotação se ela for recente — e o
//     /api/me leva o aviso para a tela.
// ─────────────────────────────────────────────────────────────────────────────
import type { Request, Response, NextFunction } from "express";
import { eq } from "drizzle-orm";
import { db, plataformaMarcasTable } from "@workspace/db";
import { logger } from "./logger";
import { bancoDeProducao, dominioPublico, ehPedidoLocal } from "./ambiente-regras";

const CHAVE = "dominio_publico";
const ANOTAR_A_CADA_MS = 10 * 60_000;
const CACHE_MS = 60_000;

let anotadoEm = 0;
let cache: { em: number; marca: { valor: string; atualizadoEm: Date } | null } | null = null;
export function anotarDominioPublico(req: Request, _res: Response, next: NextFunction): void {
  next();
  const dominio = dominioPublico(req.hostname);
  if (!dominio || Date.now() - anotadoEm < ANOTAR_A_CADA_MS) return;
  anotadoEm = Date.now();
  const agora = new Date();
  void db.insert(plataformaMarcasTable).values({ chave: CHAVE, valor: dominio, atualizadoEm: agora })
    .onConflictDoUpdate({ target: plataformaMarcasTable.chave, set: { valor: dominio, atualizadoEm: agora } })
    .then(() => { cache = null; })
    .catch((err: unknown) => {
      anotadoEm = 0; // tenta de novo no próximo pedido
      logger.warn({ msg: err instanceof Error ? err.message : String(err) }, "[ambiente] não consegui anotar o domínio público");
    });
}

async function marcaDoDominio(): Promise<{ valor: string; atualizadoEm: Date } | null> {
  if (cache && Date.now() - cache.em < CACHE_MS) return cache.marca;
  const [m] = await db.select().from(plataformaMarcasTable).where(eq(plataformaMarcasTable.chave, CHAVE)).limit(1);
  cache = { em: Date.now(), marca: m ? { valor: m.valor, atualizadoEm: m.atualizadoEm } : null };
  return cache.marca;
}

/** Este pedido vem do próprio computador, e o banco atende o site público? Então é a produção. */
export async function bancoDeProducaoVistoDaqui(req: Request): Promise<{ dominio: string; visto_em: string } | null> {
  if (!ehPedidoLocal({ hostname: req.hostname, remoto: req.socket?.remoteAddress, encaminhado: req.headers["x-forwarded-for"] })) return null;
  try {
    return bancoDeProducao(await marcaDoDominio(), new Date());
  } catch {
    return null; // a tabela ainda não existe (boot antigo) ou o banco oscilou: sem aviso, sem erro
  }
}
