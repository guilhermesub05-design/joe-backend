// ───────────────────────────────────────────────────────────
// melhorias-100 — as categorias (ramos) no banco: o que cada uma vê, como o Master
// Admin deixou no Command Center (por cima do padrão de lib/ramo-regras.ts), e a
// categoria do cadastro pelo CNAE da Receita. Os ajustes da plataforma já guardam
// em memória por alguns segundos; mudar no Command Center vale no clique seguinte.
// ───────────────────────────────────────────────────────────
import { gravarAjuste, lerAjuste } from "./ajustes-plataforma";
import { consultarCnpjNaReceita } from "./cnpj-receita";
import { fichaDoCnpj } from "./prospeccao-regras";
import { logger } from "./logger";
import { codigosDosSegmentos } from "./servicos-segmentos";
import { RAMO_GERAL, VERSAO_DAS_ABAS, lerConfigDosRamos, migrarConfigGuardada, ramoDoCadastro, ramosComConfig, type ConfigDosRamos, type Ramo } from "./ramo-regras";

export const CHAVE_DOS_RAMOS = "ramos_config";

/** A configuração gravada (só a parte que vale). */
export async function configDosRamos(): Promise<ConfigDosRamos> {
  try {
    // melhorias-104: os segmentos de Serviços criados no botão também são abas; o apagado cai fora sem derrubar a categoria.
    const [guardado, extras] = await Promise.all([lerAjuste(CHAVE_DOS_RAMOS), codigosDosSegmentos()]);
    return lerConfigDosRamos(migrarConfigGuardada(guardado), { extras, tolerante: true }).config;
  } catch (err) {
    logger.error({ err }, "[ramos] não consegui ler o que cada categoria vê — valendo o padrão");
    return {};
  }
}

/** As categorias em vigor. */
export async function ramosEmVigor(): Promise<Ramo[]> {
  return ramosComConfig(await configDosRamos());
}

export async function gravarConfigDosRamos(config: ConfigDosRamos, porQuem: string): Promise<void> {
  // melhorias-103: gravado com a marca da lista nova (a aba Produtos é escolha da categoria).
  const marcado = Object.fromEntries(Object.entries(config).map(([codigo, c]) => [codigo, { ...c, versao: VERSAO_DAS_ABAS }]));
  await gravarAjuste(CHAVE_DOS_RAMOS, marcado, porQuem);
}

/**
 * A categoria de uma empresa que se cadastra: pelo CNAE principal do CNPJ na Receita (a mesma memória da
 * consulta que a tela de cadastro acabou de fazer). Receita fora do ar, CNPJ sem CNAE ou CNAE de fora da
 * lista: a geral. A pessoa não escolhe; o Master Admin troca no Command Center.
 */
export async function ramoDoCadastroPeloCnpj(cnpj: string): Promise<string> {
  try {
    if (!/^\d{14}$/.test(cnpj)) return RAMO_GERAL;
    const r = await consultarCnpjNaReceita(cnpj);
    const ficha = r.status === "ok" ? fichaDoCnpj(cnpj, r.bruto) : null;
    return ramoDoCadastro(ficha?.cnae ?? null, await ramosEmVigor());
  } catch (err) {
    logger.warn({ err }, "[ramos] não consegui ler o CNAE no cadastro — categoria geral");
    return RAMO_GERAL;
  }
}
