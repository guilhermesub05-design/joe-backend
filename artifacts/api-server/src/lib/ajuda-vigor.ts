// Issue #35: os artigos de ajuda com o dos planos lido da vitrine em vigor (a matriz do servidor).
import { artigosEmVigor, ARTIGOS, type Artigo } from "./ajuda-artigos";
import { matrizDePlanos } from "./plano-banco";
import { vitrineCompleta } from "./planos-config";

export async function artigosDaAjuda(): Promise<Artigo[]> {
  try { return artigosEmVigor(await vitrineCompleta(await matrizDePlanos())); } catch { return [...ARTIGOS]; }
}
