// ───────────────────────────────────────────────────────────
// A tabela de preços 2027 (issue #17) — o que não cabe na conta da assinatura:
//
//   • a sugestão de plano fechado no montador do Personalizado: se o que a
//     pessoa montou custa o mesmo ou mais que um plano fechado que já tem
//     tudo aquilo (e os usuários), a tela mostra o plano e a economia. O
//     Personalizado nunca é o caminho mais barato para ter tudo;
//   • a implantação do Personalizado: valor de tabela, valor negociado (com
//     quem aprovou e o motivo, quando há desconto), abatida no anual;
//   • o preço de fundador: um preço travado por empresa, que não mexe na
//     tabela pública.
// Puro, sem banco: testado em milissegundos.
// ───────────────────────────────────────────────────────────
import { planosDoRecurso, RECURSOS, cotasEfetivasPorPlano, type Matriz, type Plano, type Recurso } from "./plano-regras.ts";
import {
  PRECO_MENSAL, NOME_DO_PLANO, IMPLANTACAO, PISO_DO_PERSONALIZADO, VENDEDORES_DO_PERSONALIZADO, recursosDosModulos, valorDoPacote,
  type Ciclo, type Modulos, type PlanoPago,
} from "./cobranca-regras.ts";

export const PLANOS_FECHADOS: readonly PlanoPago[] = ["pro", "business", "ultra"];

export type Sugestao = { plano: PlanoPago; nome: string; preco: number; economia: number; usuarios: number | null } | null;

/**
 * O plano fechado mais barato que já tem os módulos escolhidos e os usuários
 * pedidos e custa o mesmo ou menos que o Personalizado montado (por mês).
 */
export function sugestaoDePlanoFechado(o: { modulos: Modulos; extras: number; matriz?: Matriz }): Sugestao {
  const total = valorDoPacote({ plano: "personalizado", ciclo: "mensal", avulsos: Math.max(0, Math.trunc(o.extras || 0)), modulos: o.modulos });
  const usuarios = VENDEDORES_DO_PERSONALIZADO + Math.max(0, Math.trunc(o.extras || 0));
  const recursos = recursosDosModulos(o.modulos).filter((r): r is Recurso => Object.prototype.hasOwnProperty.call(RECURSOS, r));
  const cotas = cotasEfetivasPorPlano(o.matriz);
  for (const plano of PLANOS_FECHADOS) {
    const preco = PRECO_MENSAL[plano];
    const lugares = cotas[plano as Plano].usuarios;
    const cabe = lugares === null || lugares >= usuarios;
    const tem = recursos.every((r) => planosDoRecurso(r, o.matriz).includes(plano as Plano));
    if (cabe && tem && preco <= total) {
      return { plano, nome: NOME_DO_PLANO[plano], preco, economia: Math.round((total - preco) * 100) / 100, usuarios: lugares };
    }
  }
  return null;
}

// ── A implantação do Personalizado ─────────────────────────────────────────
export type ImplantacaoNegociada = { valor: number; motivo: string | null; aprovadoPor: string; em: string };
export type Implantacao = {
  /** Só o Personalizado tem implantação (decisão do Leandro, 25/12/2026). */
  tem: boolean;
  tabela: number;
  valor: number;
  desconto: number;
  /** No anual, a implantação sai inteira (abatida no plano). */
  abatida: boolean;
  /** O que entra na primeira cobrança. */
  cobrar: number;
};

export function implantacaoDoPacote(o: { plano: string; ciclo: Ciclo; negociada?: { valor: number } | null; tabela?: number; jaFeita?: boolean }): Implantacao {
  const tabela = o.tabela ?? IMPLANTACAO;
  if (o.plano !== "personalizado") return { tem: false, tabela: 0, valor: 0, desconto: 0, abatida: false, cobrar: 0 };
  const valor = o.negociada ? Math.min(tabela, Math.max(0, o.negociada.valor)) : tabela;
  const abatida = o.ciclo === "anual";
  // A implantação é uma vez por empresa: já cobrada (ou abatida no anual), não entra de novo.
  return { tem: true, tabela, valor, desconto: Math.round((tabela - valor) * 100) / 100, abatida, cobrar: abatida || o.jaFeita ? 0 : valor };
}

/**
 * A implantação já foi feita (revisão do PR #19): trocar módulos, ciclo ou plano
 * numa assinatura viva não é implantação nova; reassinar depois de cancelar
 * também não, quando a assinatura de antes já registrou a implantação.
 */
export function implantacaoJaFeita(o: { assinaturaViva: boolean; registroAnterior: unknown }): boolean {
  if (o.assinaturaViva) return true;
  const r = o.registroAnterior;
  return !!r && typeof r === "object" && (r as { tem?: unknown }).tem === true;
}

/** O que o admin mandou para a implantação negociada: valor de 0 à tabela; com desconto, o motivo é obrigatório. */
export function lerImplantacaoNegociada(v: unknown, tabela = IMPLANTACAO): { ok: true; valor: number; motivo: string | null } | { ok: false; erro: string } {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const bruto = typeof o.valor === "string" ? Number(o.valor.replace(/\./g, "").replace(",", ".")) : o.valor;
  if (typeof bruto !== "number" || !Number.isFinite(bruto) || bruto < 0 || bruto > tabela) {
    return { ok: false, erro: `O valor da implantação vai de R$ 0 a R$ ${tabela.toLocaleString("pt-BR")} (o valor de tabela).` };
  }
  const valor = Math.round(bruto * 100) / 100;
  const motivo = typeof o.motivo === "string" ? o.motivo.replace(/\s+/g, " ").trim().slice(0, 200) : "";
  if (valor < tabela && !motivo) return { ok: false, erro: "Com desconto na implantação, escreva o motivo (fica registrado com quem aprovou)." };
  return { ok: true, valor, motivo: motivo || null };
}

// ── O preço de fundador ────────────────────────────────────────────────────
export type PrecoTravado = { plano: PlanoPago; mensal: number; motivo: string; aprovadoPor: string; em: string; ate: string | null };

/**
 * O preço travado vale para o plano dele, até a data (quando há), e nunca acima da tabela.
 * A trava é do VALOR TOTAL do mês (no Personalizado: base + módulos + usuários extras,
 * não só a base), e no Personalizado nunca fica abaixo do piso: max(piso, trava).
 */
export const ESCOPO_DA_TRAVA = "total do mês (no Personalizado: base + módulos + usuários extras), nunca abaixo do piso";
export function precoMensalComTrava(plano: PlanoPago, tabela: number, trava: PrecoTravado | null, agora: Date, piso = PISO_DO_PERSONALIZADO): { mensal: number; travado: boolean } {
  if (!trava || trava.plano !== plano) return { mensal: tabela, travado: false };
  if (trava.ate && new Date(trava.ate).getTime() < agora.getTime()) return { mensal: tabela, travado: false };
  const travado = Math.min(tabela, trava.mensal);
  return { mensal: plano === "personalizado" ? Math.max(piso, travado) : travado, travado: true };
}

export function lerPrecoTravado(v: unknown, piso = PISO_DO_PERSONALIZADO): { ok: true; plano: PlanoPago; mensal: number; motivo: string; ate: string | null } | { ok: false; erro: string } {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const plano = o.plano;
  if (typeof plano !== "string" || !(PLANOS_FECHADOS as readonly string[]).concat("personalizado").includes(plano)) return { ok: false, erro: "Escolha o plano do preço de fundador." };
  const bruto = typeof o.mensal === "string" ? Number(o.mensal.replace(/\./g, "").replace(",", ".")) : o.mensal;
  if (typeof bruto !== "number" || !Number.isFinite(bruto) || bruto < 1 || bruto > 100_000) return { ok: false, erro: "O preço de fundador por mês vai de R$ 1 a R$ 100.000." };
  if (plano === "personalizado" && bruto < piso) return { ok: false, erro: `No Personalizado, o preço de fundador é o total do mês e não fica abaixo do piso (R$ ${piso.toLocaleString("pt-BR")}).` };
  const motivo = typeof o.motivo === "string" ? o.motivo.replace(/\s+/g, " ").trim().slice(0, 200) : "";
  if (!motivo) return { ok: false, erro: "Escreva o motivo do preço de fundador (fica registrado com quem aprovou)." };
  const ate = typeof o.ate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(o.ate) ? o.ate : null;
  return { ok: true, plano: plano as PlanoPago, mensal: Math.round(bruto * 100) / 100, motivo, ate };
}
