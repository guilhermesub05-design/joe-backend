// ─────────────────────────────────────────────────────────────────────────────
// Os ajustes da plataforma (Command Center): interruptores, cotas, limites
//
// Uma tabela chave → valor (plataforma_ajustes), lida a cada pedido que passa
// por um interruptor. Cache curto (10 s) e esvaziado na hora em que o Command
// Center grava: o clique vale no pedido seguinte desta instância e em até 10 s
// nas outras (a Hostinger sobe mais de uma).
//
// Com o banco fora do ar, vale o último retrato lido — um interruptor ligado
// não pode "desligar sozinho" porque o banco piscou, e nem o contrário.
// ─────────────────────────────────────────────────────────────────────────────
import { eq } from "drizzle-orm";
import { db, isDatabaseConfigured, plataformaAjustesTable } from "@workspace/db";
import { logger } from "./logger";

export type Ajuste = { valor: unknown; alteradoPor: string; alteradoEm: Date };

export const VALIDADE_DOS_AJUSTES_MS = 10_000;
let cache: { em: number; mapa: Map<string, Ajuste> } | null = null;
let lendo: Promise<Map<string, Ajuste>> | null = null;

export function esquecerAjustes(): void {
  cache = null;
}

export async function lerAjustes(): Promise<Map<string, Ajuste>> {
  if (cache && Date.now() - cache.em < VALIDADE_DOS_AJUSTES_MS) return cache.mapa;
  if (!isDatabaseConfigured) return new Map();
  // Vários pedidos ao mesmo tempo com o cache vencido fazem UMA leitura só.
  lendo ??= (async () => {
    try {
      const linhas = await db.select().from(plataformaAjustesTable);
      const mapa = new Map(linhas.map((l) => [l.chave, { valor: l.valor, alteradoPor: l.alteradoPor, alteradoEm: l.alteradoEm }]));
      cache = { em: Date.now(), mapa };
      return mapa;
    } catch (err) {
      logger.warn({ msg: (err as Error)?.message }, "[ajustes] não consegui ler os ajustes da plataforma — vale o último retrato");
      return cache?.mapa ?? new Map<string, Ajuste>();
    } finally {
      lendo = null;
    }
  })();
  return lendo;
}

export async function lerAjuste<T = unknown>(chave: string): Promise<T | undefined> {
  return (await lerAjustes()).get(chave)?.valor as T | undefined;
}

/** Os ajustes cujo nome começa com o prefixo ("pausa:", "cota_ia:"...). */
export async function ajustesComPrefixo(prefixo: string): Promise<Map<string, Ajuste>> {
  const todos = await lerAjustes();
  return new Map([...todos].filter(([k]) => k.startsWith(prefixo)));
}

export async function gravarAjuste(chave: string, valor: unknown, porQuem: string): Promise<void> {
  const agora = new Date();
  await db.insert(plataformaAjustesTable)
    .values({ chave, valor: valor as never, alteradoPor: porQuem.slice(0, 120), alteradoEm: agora })
    .onConflictDoUpdate({ target: plataformaAjustesTable.chave, set: { valor: valor as never, alteradoPor: porQuem.slice(0, 120), alteradoEm: agora } });
  esquecerAjustes();
}

export async function apagarAjuste(chave: string): Promise<boolean> {
  const r = await db.delete(plataformaAjustesTable).where(eq(plataformaAjustesTable.chave, chave)).returning({ chave: plataformaAjustesTable.chave });
  esquecerAjustes();
  return r.length > 0;
}
