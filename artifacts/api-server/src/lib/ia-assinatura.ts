// ─────────────────────────────────────────────────────────────────────────────
// A chave de IA DESTA empresa
//
// Resolve, por dono, a chave de API que a empresa cadastrou. É a metade suja
// da dupla: ia-assinatura-regras.ts decide, este arquivo busca.
//
// POR QUE NÃO GUARDAR NUMA VARIÁVEL DE MÓDULO
//
// Porque é exatamente o que fizeram com as chaves Gemini (configureGeminiKeys
// em lib/gemini.ts): a chave da última empresa que salvou passa a valer para
// todas. Com uma chave da plataforma isso só é feio; com a chave de API de um
// cliente, é uma empresa pagando a IA das outras. Então aqui a chave é sempre
// buscada pelo ownerId e devolvida ao chamador, nunca instalada em lugar
// nenhum.
//
// O CACHE
//
// Sem cache, cada chamada de IA viraria uma consulta a mais no Postgres. Com
// um cache eterno, trocar a chave não teria efeito até reiniciar. 60 segundos
// resolve os dois: a consulta some do caminho quente e a troca vale sozinha em
// menos de um minuto — e imediatamente quando o próprio salvamento avisa, via
// esquecerChaveDoDono().
// ─────────────────────────────────────────────────────────────────────────────

import type { Request, Response, NextFunction } from "express";
import { eq, desc } from "drizzle-orm";
import { db, isDatabaseConfigured, settingsTable } from "@workspace/db";
import { logger } from "./logger";
import { umaLeituraPorVez } from "./uma-leitura";
import { contextoIa } from "./ia-carteira";

const VALIDADE_MS = 60_000;

type Entrada = { chave: string | null; em: number };
const cache = new Map<number, Entrada>();
// Doze pedidos da mesma tela com o cache vencido: uma leitura só (uma-leitura.ts).
const leituras = umaLeituraPorVez<number, string | null>();

/**
 * A chave OpenAI desta empresa, ou null se ela não cadastrou nenhuma.
 *
 * Nunca lança: falha de banco devolve null, e o efeito é a conta usar a IA da
 * plataforma — degradar para "funciona e custa ao Leandro" é melhor que
 * derrubar a tela do cliente.
 */
export async function chaveOpenAiDoDono(ownerId: number | null | undefined): Promise<string | null> {
  if (!isDatabaseConfigured || !ownerId) return null;

  const agora = Date.now();
  const guardada = cache.get(ownerId);
  if (guardada && agora - guardada.em < VALIDADE_MS) return guardada.chave;

  const dono = ownerId;
  return leituras.ler(dono, async () => {
    const geracao = leituras.geracao();
    try {
      const [row] = await db
        .select({ openaiKey: settingsTable.openaiKey })
        .from(settingsTable)
        .where(eq(settingsTable.ownerId, dono))
        .orderBy(desc(settingsTable.id))
        .limit(1);
      const chave = (row?.openaiKey ?? "").trim() || null;
      if (geracao === leituras.geracao()) cache.set(dono, { chave, em: agora });
      return chave;
    } catch (err) {
      logger.warn({ err, ownerId: dono }, "[ia] não consegui ler a chave de IA da empresa — usando a IA da plataforma");
      // Não grava no cache: erro momentâneo não deve valer por um minuto.
      return null;
    }
  });
}

/** Chamado ao salvar as Configurações, para a troca valer no clique seguinte. */
export function esquecerChaveDoDono(ownerId: number | null | undefined): void {
  if (ownerId) { leituras.esquecer(ownerId); cache.delete(ownerId); }
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Chave de IA da empresa desta requisição (null = usa a da plataforma). */
      iaChaveOpenAi?: string | null;
    }
  }
}

/**
 * Resolve a chave uma vez por requisição e deixa em `req.iaChaveOpenAi`.
 *
 * Fica num middleware, e não num `await` antes de cada `getModel`, porque há
 * 18 lugares chamando o modelo: espalhar a busca seria 18 chances de alguém
 * esquecer — e esquecer aqui significa cobrar do cliente errado. Roda depois
 * do attachOwner, que é quem define de qual portal é a requisição.
 */
export async function carregarChaveIA(req: Request, _res: Response, next: NextFunction): Promise<void> {
  req.iaChaveOpenAi = await chaveOpenAiDoDono(req.ownerId);
  // melhorias-101: a chave vai também para o contexto da IA (lib/ia-carteira.ts), e assim TODA chamada de IA
  // desta requisição sai pela conta da empresa — não só as rotas que passam a chave à mão. O Master Admin
  // visitando o portal de um cliente (o contexto sem empresa) não gasta a conta do cliente.
  const ctx = contextoIa.getStore();
  if (ctx && ctx.ownerId) ctx.chave = req.iaChaveOpenAi;
  next();
}
