// Issue #35/#37: os artigos de ajuda com o dos planos lido da vitrine em vigor (a matriz do servidor) e os extras
// (usuário extra, pacote de IA e anual) com os preços da cobrança.
import { artigosEmVigor, ARTIGOS, type Artigo } from "./ajuda-artigos";
import { matrizDePlanos } from "./plano-banco";
import { vitrineCompleta } from "./planos-config";
import { PRECO_VENDEDOR_AVULSO, MESES_PAGOS_NO_ANUAL } from "./cobranca-regras";
import { pacoteDeRecarga } from "./ia-carteira-regras";

export async function artigosDaAjuda(): Promise<Artigo[]> {
  try {
    const v = await vitrineCompleta(await matrizDePlanos());
    return artigosEmVigor(v, { usuario: PRECO_VENDEDOR_AVULSO, pacote: pacoteDeRecarga().centavos / 100, mesesAnual: MESES_PAGOS_NO_ANUAL });
  } catch { return [...ARTIGOS]; }
}
