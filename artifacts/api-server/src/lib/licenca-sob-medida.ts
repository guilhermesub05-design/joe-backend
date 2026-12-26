// ─────────────────────────────────────────────────────────────────────────────
// A licença sob medida de cada empresa, valendo em todas as portas
//
// O plano diz o que a empresa tem; a licença sob medida (companies.limites e
// companies.recursos, marcados pelo Master Admin ao provisionar ou depois)
// corrige por cima: "este cliente tem 40 vendedores no Standard", "este não
// quer Copilot nem no Pro", "este ganhou o WhatsApp no Gratuito". As regras são
// de lib/provisionamento-regras.ts; aqui elas encontram o banco e as rotas.
//
// Todas as portas de plano passam por aqui — exigeRecurso, os assentos da
// Equipe, a cota do Copilot, a de propostas, os Contratos, o /api/plano/uso que
// desenha o menu e os cadeados. Uma decisão, um lugar.
//
// O Master Admin não é travado (como em planoDaRequisicao): dentro do portal de
// um cliente ele precisa abrir a tela que foi conferir.
//
// Cache curto (30 s, como a licença), e "esquecer" na hora em que o Command
// Center muda a licença — no processo que mudou; os outros acertam em 30 s.
// ─────────────────────────────────────────────────────────────────────────────
import type { Request } from "express";
import { eq } from "drizzle-orm";
import { db, companiesTable, assinaturasTable, isDatabaseConfigured } from "@workspace/db";
import { isAdmin, ownerId } from "./tenant";
import { umaLeituraPorVez } from "./uma-leitura";
import { cotasEfetivas, temNoPlano, type Cotas, type Matriz, type Plano, type Recurso } from "./plano-regras";
import { aplicarLimites, lerLimites, lerRecursosSobMedida, recursoComSobMedida, type Limites, type RecursosSobMedida } from "./provisionamento-regras";
import { avulsosQueValem, vendeAvulsos, lerModulos, recursosDosModulos, tokensDosModulos, VENDEDORES_DO_PERSONALIZADO, type Modulos } from "./cobranca-regras";
import { RECURSOS } from "./plano-regras";

/**
 * `avulsos`: os vendedores avulsos da assinatura que valem agora (venda de
 * licenças, item 6) — lugares a mais na Equipe, por cima do limite do plano
 * (ou do limite sob medida). Vêm da assinatura, não do Command Center.
 */
export type SobMedida = {
  limites: Limites; recursos: RecursosSobMedida; avulsos?: number;
  /**
   * O Personalizado (melhorias-51): a assinatura viva traz os módulos (as
   * funcionalidades que eles abrem, por cima do Gratuito), os 5 lugares mais os
   * avulsos, e os tokens de IA do Pacote de IA (`tokens`, por mês).
   */
  personalizado?: { modulos: Modulos };
  tokens?: number;
  /**
   * melhorias-54: quem já assinava antes da escada nova mantém o que o plano
   * dele abria (as funcionalidades, as cotas e os tokens de antes) enquanto
   * continuar NESSE plano. Trocou de plano, vale a regra nova (e a cobrança
   * apaga a herança: lib/cobranca-banco.ts, definirPlano).
   */
  herdado?: Herdado | null;
};
export type Herdado = { plano: string; personalizado?: boolean; recursos: string[]; cotas: Cotas; tokens: number; desde?: string };

/** A herança vale agora? Só no mesmo plano (e, a do Personalizado, enquanto a assinatura dele valer). */
export function herdadoQueVale(sob: SobMedida, plano: Plano): Herdado | null {
  const h = sob.herdado;
  if (!h || h.plano !== plano) return null;
  return h.personalizado && !sob.personalizado ? null : h;
}
/** Leitura do que está gravado: forma estragada não herda nada. */
export function lerHerdado(v: unknown): Herdado | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.plano !== "string" || !Array.isArray(o.recursos) || !o.cotas || typeof o.cotas !== "object") return null;
  const c = o.cotas as Record<string, unknown>;
  const cota = (x: unknown): number | null => (x === null ? null : typeof x === "number" && Number.isInteger(x) && x >= 0 ? x : 0);
  return {
    plano: o.plano, personalizado: o.personalizado === true,
    recursos: (o.recursos as unknown[]).filter((r): r is string => typeof r === "string"),
    cotas: { reunioes: cota(c.reunioes), vendedores: cota(c.vendedores), propostas: cota(c.propostas), usuarios: c.usuarios === undefined ? null : cota(c.usuarios) },
    tokens: typeof o.tokens === "number" && o.tokens > 0 ? Math.floor(o.tokens) : 0,
    desde: typeof o.desde === "string" ? o.desde : undefined,
  };
}
/** A maior das duas cotas (null = ilimitado ganha). */
function maior(a: number | null, b: number | null): number | null {
  return a === null || b === null ? null : Math.max(a, b);
}
export const SEM_SOB_MEDIDA: SobMedida = Object.freeze({ limites: {}, recursos: {}, avulsos: 0 }) as SobMedida;

const VALIDADE_MS = 30_000;
const guardado = new Map<number, { valor: SobMedida; ate: number }>();
const leituras = umaLeituraPorVez<number, SobMedida>();

export async function sobMedidaDaEmpresa(empresa: number): Promise<SobMedida> {
  if (!isDatabaseConfigured || !Number.isInteger(empresa) || empresa <= 0) return SEM_SOB_MEDIDA;
  const c = guardado.get(empresa);
  if (c && c.ate > Date.now()) return c.valor;
  const geracao = leituras.geracao();
  const valor = await leituras.ler(empresa, async () => {
    const [[e], [a]] = await Promise.all([
      db.select({ limites: companiesTable.limites, recursos: companiesTable.recursos, herdado: companiesTable.herdado })
        .from(companiesTable).where(eq(companiesTable.id, empresa)).limit(1),
      db.select({ plano: assinaturasTable.plano, status: assinaturasTable.status, planoAte: assinaturasTable.planoAte, vendedoresExtras: assinaturasTable.vendedoresExtras, modulos: assinaturasTable.modulos })
        .from(assinaturasTable).where(eq(assinaturasTable.empresaId, empresa)).limit(1),
    ]);
    if (!e) return SEM_SOB_MEDIDA;
    const base: SobMedida = { limites: lerLimites(e.limites), recursos: lerRecursosSobMedida(e.recursos), avulsos: avulsosQueValem(a, new Date()), herdado: lerHerdado(e.herdado) };
    return a?.plano === "personalizado" ? comPersonalizado(base, a, new Date()) : base;
  });
  if (geracao === leituras.geracao()) guardado.set(empresa, { valor, ate: Date.now() + VALIDADE_MS });
  return valor;
}

/**
 * O Personalizado por cima da licença: enquanto a assinatura vale (paga, em
 * atraso dentro da carência, ou cancelada até o fim do período pago), os
 * módulos abrem as funcionalidades deles — o que o Master Admin marcou à mão
 * continua mandando —, a Equipe ganha os 5 lugares mais os avulsos, e o Pacote
 * de IA soma tokens na cota do mês. Antes do primeiro pagamento, nada disso.
 */
export function comPersonalizado(
  base: SobMedida, a: { status: string; planoAte: Date | null; vendedoresExtras: number; modulos: unknown }, agora: Date,
): SobMedida {
  const vale = a.status === "ativa" || a.status === "atrasada" || (a.status === "cancelada" && !!a.planoAte && a.planoAte.getTime() > agora.getTime());
  if (!vale) return base;
  const modulos = lerModulos(a.modulos, false) ?? {};
  const recursos: RecursosSobMedida = { ...base.recursos };
  for (const r of recursosDosModulos(modulos)) {
    if (Object.prototype.hasOwnProperty.call(RECURSOS, r) && recursos[r as Recurso] === undefined) recursos[r as Recurso] = true;
  }
  // melhorias-54: a base do Personalizado é o Gratuito com o Suporte.
  if (recursos.suporte === undefined) recursos.suporte = true;
  const extras = Math.max(0, Math.trunc(a.vendedoresExtras || 0));
  const limites: Limites = { ...base.limites };
  if (limites.vendedores === undefined) limites.vendedores = VENDEDORES_DO_PERSONALIZADO + extras;
  // Issue #17: a base do Personalizado tem 5 usuários, mais os usuários extras da assinatura.
  if (limites.usuarios === undefined) limites.usuarios = VENDEDORES_DO_PERSONALIZADO + extras;
  return { limites, recursos, avulsos: 0, personalizado: { modulos }, tokens: tokensDosModulos(modulos), herdado: base.herdado ?? null };
}

export function esquecerSobMedida(empresa?: number): void {
  if (empresa === undefined) guardado.clear(); else guardado.delete(empresa);
  leituras.esquecer(empresa);
}

/** A licença sob medida que vale para ESTA requisição (nenhuma, para o Master Admin). */
export async function sobMedidaDoPedido(req: Request): Promise<SobMedida> {
  return isAdmin(req) ? SEM_SOB_MEDIDA : sobMedidaDaEmpresa(ownerId(req));
}

/**
 * As cotas da empresa: as do plano (com a matriz), os limites sob medida por
 * cima e os vendedores avulsos da assinatura somados (só no plano que os vende,
 * e só onde há limite: ilimitado continua ilimitado).
 */
export function cotasComSobMedida(plano: Plano, matriz: Matriz, sob: SobMedida): Cotas {
  let doPlano = cotasEfetivas(plano, matriz);
  const h = herdadoQueVale(sob, plano);
  if (h) doPlano = { reunioes: maior(doPlano.reunioes, h.cotas.reunioes), vendedores: maior(doPlano.vendedores, h.cotas.vendedores), propostas: maior(doPlano.propostas, h.cotas.propostas), usuarios: maior(doPlano.usuarios, h.cotas.usuarios) };
  const c = aplicarLimites(doPlano, sob.limites);
  const avulsos = vendeAvulsos(plano) ? Math.max(0, sob.avulsos ?? 0) : 0;
  // Issue #17: o lugar avulso é um usuário a mais (e, onde a Equipe tem teto, um cadastro a mais).
  return avulsos ? { ...c, vendedores: c.vendedores !== null ? c.vendedores + avulsos : null, usuarios: c.usuarios !== null ? c.usuarios + avulsos : null } : c;
}

/** A funcionalidade abre para a empresa? O plano decide; a marcação dela, por cima. */
export function recursoComLicenca(recurso: Recurso, plano: Plano, matriz: Matriz, sob: SobMedida): boolean {
  const herdou = !!herdadoQueVale(sob, plano)?.recursos.includes(recurso);
  return recursoComSobMedida(temNoPlano(plano, recurso, matriz) || herdou, sob.recursos[recurso]);
}

/** Atalhos para as rotas. */
export async function cotasDoPedido(req: Request, plano: Plano, matriz: Matriz): Promise<Cotas> {
  return cotasComSobMedida(plano, matriz, await sobMedidaDoPedido(req));
}
export async function recursoNoPedido(req: Request, recurso: Recurso, plano: Plano, matriz: Matriz): Promise<boolean> {
  return recursoComLicenca(recurso, plano, matriz, await sobMedidaDoPedido(req));
}
