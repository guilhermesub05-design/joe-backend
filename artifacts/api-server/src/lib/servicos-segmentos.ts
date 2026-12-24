// ───────────────────────────────────────────────────────────
// melhorias-104 — os segmentos de Serviços guardados nos ajustes da plataforma (sem tabela nova).
// As regras (quem vê, o formulário, as categorias) ficam em lib/servicos-segmentos-regras.ts.
// ───────────────────────────────────────────────────────────
import { gravarAjuste, lerAjuste } from "./ajustes-plataforma";
import { logger } from "./logger";
import { lerSegmentosGuardados, type Segmento } from "./servicos-segmentos-regras";

export const CHAVE_DOS_SEGMENTOS = "servicos_segmentos";

/** Os segmentos criados no botão "+ Novo segmento" (a Barbearia vem com o JOE e não fica aqui). */
export async function segmentosGuardados(): Promise<Segmento[]> {
  try {
    return lerSegmentosGuardados(await lerAjuste(CHAVE_DOS_SEGMENTOS));
  } catch (err) {
    logger.error({ err }, "[segmentos] não consegui ler os segmentos de Serviços — valendo só a Barbearia");
    return [];
  }
}

/** Os códigos dos segmentos criados: as abas que as categorias também podem ter. */
export const codigosDosSegmentos = async (): Promise<string[]> => (await segmentosGuardados()).map((s) => s.codigo);

export async function gravarSegmentos(lista: readonly Segmento[], porQuem: string): Promise<void> {
  await gravarAjuste(CHAVE_DOS_SEGMENTOS, lista, porQuem);
}
