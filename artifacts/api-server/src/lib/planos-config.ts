// ─────────────────────────────────────────────────────────────────────────────
// Os planos editados à mão no Command Center (melhorias-54) — o banco
//
// Mora em plataforma_ajustes ("planos_config"). Cada leitura põe a
// configuração em vigor (as cotas, os tokens e o catálogo do Personalizado que
// as travas e a cobrança usam): a matriz de planos chama esta leitura a cada
// renovação dela (lib/plano-banco.ts), então uma gravação vale na hora para
// quem gravou e em segundos para o resto.
// ─────────────────────────────────────────────────────────────────────────────
import { db, isDatabaseConfigured, plataformaAjustesTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { esquecerAjustes, gravarAjuste, lerAjuste } from "./ajustes-plataforma";
import { CONFIG_PADRAO, aplicarConfig, lerConfigDosPlanos, semATabelaAntiga, type ConfigDosPlanos } from "./planos-config-regras";
import { logger } from "./logger";
import { cotasEfetivasPorPlano, type Matriz } from "./plano-regras";
import { vitrineDosPlanos, vitrineDoPersonalizado } from "./vitrine-regras";
import {
  ENTERPRISE_A_PARTIR_DE, INCLUI_O_MODULO, MESES_PAGOS_NO_ANUAL_PADRAO, MODULOS_PADRAO, PLANOS_PAGOS, PRECO_MENSAL, PRECO_MENSAL_PADRAO,
  PRECO_VENDEDOR_AVULSO, PRECO_VENDEDOR_AVULSO_PADRAO, PISO_DO_PERSONALIZADO, IMPLANTACAO, REQUISITO_DO_MODULO, VENDEDORES_DO_PERSONALIZADO, catalogoDosModulos, mesmaTabela,
  type TabelaDePrecos,
} from "./cobranca-regras";

export const CHAVE_DA_CONFIG = "planos_config";
const VALIDADE_MS = 10_000;
let guardada: { em: number; config: ConfigDosPlanos } | null = null;

export async function configDosPlanos(): Promise<ConfigDosPlanos> {
  if (guardada && Date.now() - guardada.em < VALIDADE_MS) return guardada.config;
  if (!isDatabaseConfigured) { aplicarConfig(CONFIG_PADRAO); return CONFIG_PADRAO; }
  try {
    // Issue #17: a gravada antes da tabela 2027 não traz os preços e as cotas de antes.
    const { config } = lerConfigDosPlanos(semATabelaAntiga(await lerAjuste(CHAVE_DA_CONFIG)));
    aplicarConfig(config);
    guardada = { em: Date.now(), config };
    return config;
  } catch (err) {
    logger.error({ err }, "[planos] não consegui ler a configuração dos planos — valendo o padrão");
    return guardada?.config ?? CONFIG_PADRAO;
  }
}

export function esquecerConfigDosPlanos(): void { guardada = null; }

/** Grava a configuração (já conferida) e põe em vigor agora. */
export async function gravarConfigDosPlanos(config: ConfigDosPlanos, porQuem: string): Promise<void> {
  await gravarAjuste(CHAVE_DA_CONFIG, config, porQuem);
  aplicarConfig(config);
  guardada = { em: Date.now(), config };
}

// ── A vitrine pronta (a tela de Planos do app e o site) ─────────────────────

/** Os cards dos planos, o Personalizado (a tabela de marcação) e o Enterprise, com a configuração em vigor. */
export async function vitrineCompleta(matriz: Matriz) {
  const cfg = await configDosPlanos();
  // Issue #17: a vitrine mostra só o que está à venda (Essencial, Pro e Scale); o Gratuito e o Standard ficam fora.
  const todos = vitrineDosPlanos(matriz, cotasEfetivasPorPlano(matriz), cfg);
  return {
    planos: todos.filter((c) => c.na_vitrine),
    personalizado: {
      ...vitrineDoPersonalizado(matriz, catalogoDosModulos(), {
        base: PRECO_MENSAL.personalizado, vendedores: VENDEDORES_DO_PERSONALIZADO, avulso: PRECO_VENDEDOR_AVULSO,
        requisitos: REQUISITO_DO_MODULO, inclui: INCLUI_O_MODULO,
      }, cfg),
      // Issue #17: o piso por mês e a implantação (valor de tabela; abatida no anual).
      piso: PISO_DO_PERSONALIZADO, implantacao: IMPLANTACAO,
    },
    enterprise: { a_partir_de: ENTERPRISE_A_PARTIR_DE, sob_medida: true, acima_de: PRECO_MENSAL.ultra, para: cfg.enterprise.para, linhas: cfg.enterprise.extras },
  };
}

// ── As tabelas de preço de antes (melhorias-101) ───────────────────────────
// Cada vez que o Master Admin muda um preço no Command Center, a tabela que
// valia até ali entra nesta lista. A troca de preço (lib/cobranca-banco.ts)
// passa ao preço novo quem assina por uma destas tabelas; o valor que não bate
// com nenhuma (um desconto combinado, um ajuste à mão) fica como está.
export const CHAVE_DO_HISTORICO = "precos_historico";
const MAX_TABELAS = 20;
const ehObjeto = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const numeroPositivo = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > 0;

function ehTabela(v: unknown): v is TabelaDePrecos {
  if (!ehObjeto(v) || !ehObjeto(v.mensal) || !ehObjeto(v.modulos)) return false;
  const m = v.mensal as Record<string, unknown>;
  return PLANOS_PAGOS.every((p) => numeroPositivo(m[p])) && numeroPositivo(v.avulso)
    && Number.isInteger(v.mesesAnual) && (v.mesesAnual as number) >= 1 && (v.mesesAnual as number) <= 12
    && Object.values(v.modulos as Record<string, unknown>).every((x) => typeof x === "number" && Number.isFinite(x) && x >= 0);
}

// Lido direto do banco (sem a memória de segundos dos ajustes): são dois processos no servidor.
async function historicoNoBanco(): Promise<unknown> {
  const [l] = await db.select({ valor: plataformaAjustesTable.valor }).from(plataformaAjustesTable)
    .where(eq(plataformaAjustesTable.chave, CHAVE_DO_HISTORICO)).limit(1);
  return l ? l.valor : undefined;
}

/** As tabelas de antes, da mais recente para a mais antiga. */
export async function tabelasAnteriores(): Promise<TabelaDePrecos[]> {
  if (!isDatabaseConfigured) return [];
  const v = await historicoNoBanco();
  return Array.isArray(v) ? v.filter(ehTabela) : [];
}

/**
 * A primeira vez da melhorias-101: a tabela da melhorias-100 (os preços fixos de então, o vendedor a R$ 29,
 * 10 meses no anual e o Pacote de IA, que deixou de ser vendido) entra na lista — assim quem pagava o Pacote
 * de IA no Personalizado deixa de pagar por ele na próxima cobrança.
 */
export async function semearHistoricoDePrecos(): Promise<void> {
  if (!isDatabaseConfigured) return;
  if ((await historicoNoBanco()) !== undefined) return;
  const bruto = await lerAjuste(CHAVE_DA_CONFIG);
  const { config } = lerConfigDosPlanos(bruto);
  const modulos: Record<string, number> = {};
  for (const [k, x] of Object.entries(config.precos)) if (typeof x === "number" && x > 0) modulos[k] = x;
  const precos = ehObjeto(bruto) && ehObjeto(bruto.precos) ? (bruto.precos as Record<string, unknown>) : {};
  const ia = "ia" in precos ? precos.ia : MODULOS_PADRAO.ia!.preco;
  const precoIa = typeof ia === "string" ? Number(ia.trim().replace(/\./g, "").replace(",", ".")) : ia;
  if (typeof precoIa === "number" && Number.isFinite(precoIa) && precoIa > 0) modulos.ia = Math.round(precoIa * 100) / 100;
  const daCem: TabelaDePrecos = { mensal: { ...PRECO_MENSAL_PADRAO }, avulso: PRECO_VENDEDOR_AVULSO_PADRAO, mesesAnual: MESES_PAGOS_NO_ANUAL_PADRAO, modulos };
  // Só se ninguém gravou antes (o outro processo, ou uma troca de preço): nunca por cima.
  await db.insert(plataformaAjustesTable).values({ chave: CHAVE_DO_HISTORICO, valor: [daCem] as never, alteradoPor: "melhorias-101", alteradoEm: new Date() })
    .onConflictDoNothing({ target: plataformaAjustesTable.chave });
  esquecerAjustes();
}

/** A tabela que valia até a troca entra na lista (a mesma tabela não entra duas vezes). */
export async function guardarTabelaAnterior(t: TabelaDePrecos, porQuem: string): Promise<void> {
  await semearHistoricoDePrecos();
  const lista = await tabelasAnteriores();
  if (lista.some((x) => mesmaTabela(x, t))) return;
  await gravarAjuste(CHAVE_DO_HISTORICO, [t, ...lista].slice(0, MAX_TABELAS), porQuem);
}
