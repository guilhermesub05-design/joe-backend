// ─────────────────────────────────────────────────────────────────────────────
// Serviços — o preço por m² a partir dos custos do prestador (regras, puras)
//
//   Custo por dia da equipe = Σ quantidade × custo do dia de cada profissional
//       mensal: (salário × (1 + encargos) + extras do mês) ÷ dias trabalhados no mês
//       diária: diária + extras do dia
//       por m² (empreitada): só os extras do dia — o valor por m² entra direto no custo por m²
//   Custo fixo por dia      = (custos fixos do mês + desgaste das máquinas) ÷ dias produtivos
//       dias produtivos     = dias trabalhados × equipes × % dos dias com serviço
//       desgaste por mês    = (quanto pagou − por quanto vende) ÷ meses de uso
//
//   Por m² (com a produção do serviço: m² prontos por dia):
//       material            = Σ preço da embalagem ÷ m² que ela rende × demãos × (1 + perda)
//                             (concentrado: preço ÷ ml da embalagem × ml por litro de calda ÷ m² por litro)
//                             + outros materiais por m²
//       mão de obra         = custo do dia da equipe ÷ m² por dia + Σ valor por m² de quem cobra por m²
//                             (uma vez por função: dois pintores a R$ 15/m² pintam m² diferentes)
//       EPI                 = EPI do dia × pessoas ÷ m² por dia
//       custos fixos        = custo fixo por dia ÷ m² por dia
//
//   O orçamento (área A, dificuldade d):
//       área de tempo       = A × (1 + d)        (a dificuldade alonga o trabalho, não o material)
//       dias                = ⌈área de tempo ÷ m² por dia⌉
//       custo               = material × A + (mão de obra + EPI + fixos) × área de tempo
//                             + custo do km × km por dia × dias + outros custos do serviço
//       Σ%                  = imposto da nota + taxa da forma de pagamento + comissão + reserva + lucro
//       Preço               = custo ÷ (1 − Σ%)   (o markup divisor; Σ% ≥ 100% não tem preço)
//       depois: o valor mínimo do serviço e o arredondamento para cima.
//
//   A precificação por m² (a calculadora do serviço, como a de produtos):
//       custo direto        = material + mão de obra + EPI (por m²)
//       DF                  = custos fixos por m² (em R$, da estrutura da empresa)
//       DV                  = impostos da nota + taxa da forma de pagamento + comissão + reserva (%)
//       ML                  = o lucro desejado (%)
//       Preço sugerido/m²   = (custo direto + DF) ÷ (1 − (DV + ML))   (DV + ML ≥ 100%: a trava)
//       e o caminho de volta: a um preço praticado por m², quanto sobra, a margem real e o
//       preço mínimo sem prejuízo (o ponto de equilíbrio).
//
// Conta exata: dinheiro em centavos, percentuais em pontos-base (1% = 100),
// quantidades com 2 casas (× 100) e o custo por m² em décimos de milésimo de
// centavo (× 10⁴), em BigInt, com o meio para longe do zero — o mesmo jeito da
// Precificação de produtos (lib/precificacao-regras.ts).
// ─────────────────────────────────────────────────────────────────────────────

import {
  CEM,
  MAX_CENTAVOS,
  ehForma,
  impostosDoRegime,
  lerCentavos,
  lerDecimal,
  lerImpostosGuardados,
  lerPontos,
  nomeDoImposto,
  type ChaveImposto,
  type FormaPagamento,
  type Impostos,
  type Regime,
  type Status,
  type Taxas,
} from "./precificacao-regras.ts";

/** Quantas unidades da conta fina cabem num centavo (o custo por m² tem 4 casas além do centavo). */
const ESCALA = 10_000n;
const C = BigInt(CEM);

function dividir(a: bigint, b: bigint): bigint {
  const neg = a < 0n, x = neg ? -a : a;
  const q = (2n * x + b) / (2n * b);
  return neg ? -q : q;
}
const big = (n: number | null | undefined) => BigInt(typeof n === "number" && Number.isFinite(n) ? Math.trunc(n) : 0);
const num = (b: bigint) => Number(b);

// ── Os tipos guardados ───────────────────────────────────────────────────────

export type FormaDePagar = "mensal" | "diaria" | "m2";
/**
 * Um profissional da equipe. Mensal: `valor` é o salário do mês, `encargos` o %
 * sobre ele (FGTS, 13º, férias…) e `extras` o vale-transporte, a refeição e o
 * plano do mês. Diária: `valor` é a diária e `extras` o transporte e o almoço do dia.
 * Por m² (empreitada): `valor` é quanto ele cobra por m² pronto e `extras` o transporte e o almoço do dia.
 */
export type Profissional = { id: string; funcao: string; forma: FormaDePagar; valor: number; encargos: number; extras: number };

export const CATEGORIAS_FIXAS = {
  estrutura: "Estrutura e escritório",
  pessoas: "Pessoas fora da obra",
  veiculos: "Veículos",
  licencas: "Licenças, seguros e obrigações",
  comercial: "Vendas e marketing",
  financeiro: "Bancos e pagamentos",
  outros: "Outros",
} as const;
export type CategoriaFixa = keyof typeof CATEGORIAS_FIXAS;
export type CustoFixo = { id: string; categoria: CategoriaFixa; nome: string; valor: number };
export type Equipamento = { id: string; nome: string; compra: number; revenda: number; meses: number };

/** Os custos da empresa, preenchidos uma vez (valem para todos os serviços e orçamentos). */
export type Config = {
  equipe: Profissional[];
  fixos: CustoFixo[];
  equipamentos: Equipamento[];
  /** Veículo: km com 1 litro (× 100), preço do litro (centavos), gasto extra por km (centavos). */
  kmPorLitro: number | null;
  precoLitro: number | null;
  extraPorKm: number | null;
  /** O ritmo do mês: dias trabalhados, equipes ao mesmo tempo e o % dos dias com serviço. */
  diasMes: number;
  equipes: number;
  ocupacao: number;
  /**
   * Sobre o preço (pontos-base): imposto da nota de serviço, comissão, reserva de garantia e o lucro.
   * `impostos` é o total; `impostosDetalhe`, cada imposto no seu campo (quando existe, é ele que vale).
   */
  impostos: number;
  impostosDetalhe: Impostos | null;
  comissao: number;
  reserva: number;
  margem: number;
  /** A forma de pagamento que o preço sugerido por m² usa (null: a padrão da Precificação). */
  forma: FormaDoOrcamento | null;
  /** O menor valor de um serviço e o arredondamento para cima (0, R$ 1, R$ 5 ou R$ 10), em centavos. */
  precoMinimo: number;
  arredondar: number;
};

export const CONFIG_VAZIA: Config = {
  equipe: [], fixos: [], equipamentos: [],
  kmPorLitro: null, precoLitro: null, extraPorKm: null,
  diasMes: 22, equipes: 1, ocupacao: 8_000,
  impostos: 0, impostosDetalhe: null, comissao: 0, reserva: 0, margem: 2_000, forma: null,
  precoMinimo: 0, arredondar: 0,
};

export type ModoMaterial = "rende" | "dilui";
/**
 * Um material do serviço. "rende": a embalagem rende `rende` m² por demão (× 100).
 * "dilui": produto concentrado — `volume` ml na embalagem, `dose` ml por litro de
 * calda e `cobre` m² por litro de calda (todos × 100). `demaos` é o número de
 * demãos ou de aplicações; `perda`, o que se perde (pontos-base).
 */
export type Material = {
  id: string; nome: string; modo: ModoMaterial; preco: number;
  rende: number | null; volume: number | null; dose: number | null; cobre: number | null;
  demaos: number; perda: number;
};
export type Servico = {
  nome: string; descricao: string;
  materiais: Material[];
  /** Fita, lixa, lona…: centavos por m². */
  outrosPorM2: number;
  equipe: { profissional: string; quantidade: number }[];
  /** m² prontos (com todas as demãos) que a equipe entrega por dia (× 100). */
  m2PorDia: number;
  /** EPI descartável por pessoa, por dia (centavos). */
  epiPorPessoaDia: number;
  /** Mão de obra paga por m² neste serviço (empreitada, terceiro), em centavos por m². */
  empreitadaPorM2: number;
  /** Próprios do serviço (null ou vazio: vale o padrão dos serviços). */
  margem: number | null;
  precoMinimo: number | null;
  impostos: Impostos | null;
  comissao: number | null;
  reserva: number | null;
  forma: FormaDoOrcamento | null;
  /** O preço que você cobra hoje por m², em centavos (null: nenhum). */
  precoPraticado: number | null;
};

/** O que um serviço guardado antes da melhorias-44 não tinha. */
export const SERVICO_EXTRAS: Pick<Servico, "empreitadaPorM2" | "impostos" | "comissao" | "reserva" | "forma" | "precoPraticado"> = {
  empreitadaPorM2: 0, impostos: null, comissao: null, reserva: null, forma: null, precoPraticado: null,
};

export type FormaDoOrcamento = FormaPagamento | "nenhuma";
/** O que muda a cada orçamento. */
export type Pedido = {
  /** m² (× 100). */
  area: number;
  /** A dificuldade (altura, acesso, superfície), em pontos-base: 0 a 200%. */
  dificuldade: number;
  /** Km rodados por dia (ida e volta, × 100). */
  km: number;
  /** Andaime, caçamba, pedágio… (centavos). */
  outros: number;
  forma: FormaDoOrcamento;
  /** Lucro deste orçamento (null: o do serviço ou o da empresa). */
  margem: number | null;
};

// ── A conta ──────────────────────────────────────────────────────────────────

/** O custo de um dia de um profissional, × 10⁴ centavos. */
export function custoDoDia(p: Profissional, diasMes: number): bigint {
  if (p.forma === "diaria") return (big(p.valor) + big(p.extras)) * ESCALA;
  if (p.forma === "m2") return big(p.extras) * ESCALA;
  const dias = BigInt(Math.max(1, Math.trunc(diasMes)));
  const mes = dividir(big(p.valor) * (C + big(p.encargos)) * ESCALA, C) + big(p.extras) * ESCALA;
  return dividir(mes, dias);
}

/** O desgaste de uma máquina por mês, em centavos. */
export function desgasteDoMes(e: Equipamento): number {
  const perda = Math.max(0, e.compra - e.revenda);
  return e.meses > 0 ? num(dividir(BigInt(perda), BigInt(e.meses))) : 0;
}

export type Derivados = {
  /** Custo do dia de cada profissional, em centavos. */
  diaDe: Record<string, number>;
  fixosDoMes: number;
  desgasteDoMes: number;
  /** Fixos + desgaste. */
  estruturaDoMes: number;
  /** Dias de equipe com serviço no mês (× 100). */
  diasProdutivos: number;
  /** O custo fixo que cada dia de equipe precisa cobrir, em centavos. */
  fixoPorDia: number;
  /** O custo de cada km rodado, × 10⁴ centavos. */
  custoKm: number;
};

function fixoPorDiaFino(c: Config): bigint {
  const estrutura = BigInt(c.fixos.reduce((s, f) => s + f.valor, 0) + c.equipamentos.reduce((s, e) => s + desgasteDoMes(e), 0));
  const dias = big(c.diasMes) * big(c.equipes) * big(c.ocupacao); // × 10⁴
  return dias > 0n ? dividir(estrutura * ESCALA * C, dias) : 0n;
}

function custoKmFino(c: Config): bigint {
  const combustivel = c.precoLitro && c.kmPorLitro ? dividir(big(c.precoLitro) * ESCALA * 100n, big(c.kmPorLitro)) : 0n;
  return combustivel + big(c.extraPorKm) * ESCALA;
}

export function derivados(c: Config): Derivados {
  const diaDe: Record<string, number> = {};
  for (const p of c.equipe) diaDe[p.id] = num(dividir(custoDoDia(p, c.diasMes), ESCALA));
  const fixosDoMes = c.fixos.reduce((s, f) => s + f.valor, 0);
  const desgaste = c.equipamentos.reduce((s, e) => s + desgasteDoMes(e), 0);
  return {
    diaDe, fixosDoMes, desgasteDoMes: desgaste, estruturaDoMes: fixosDoMes + desgaste,
    diasProdutivos: num(dividir(big(c.diasMes) * big(c.equipes) * big(c.ocupacao), 100n)),
    fixoPorDia: num(dividir(fixoPorDiaFino(c), ESCALA)),
    custoKm: num(custoKmFino(c)),
  };
}

/** Quanto um material custa por m², × 10⁴ centavos (null: falta um número para a conta). */
export function materialPorM2(m: Material): bigint | null {
  const vezes = BigInt(Math.max(1, Math.trunc(m.demaos))) * (C + big(m.perda));
  if (m.modo === "dilui") {
    if (!m.volume || !m.dose || !m.cobre) return null;
    // preço ÷ volume × dose ÷ cobre: as três quantidades vêm × 100, e sobra um × 100 na conta
    return dividir(big(m.preco) * ESCALA * 100n * big(m.dose) * vezes, big(m.volume) * big(m.cobre) * C);
  }
  if (!m.rende) return null;
  return dividir(big(m.preco) * ESCALA * 100n * vezes, big(m.rende) * C);
}

export type PorM2 = {
  /** Cada parte do custo por m², × 10⁴ centavos (a tela mostra com 4 casas). */
  material: number; maoDeObra: number; epi: number; fixos: number; total: number;
  /** Custo do dia da equipe do serviço e quantas pessoas, em centavos. */
  equipeDia: number; pessoas: number;
};

export type MotivoSemPreco = "sem_producao" | "sem_area" | "equipe_removida" | "material_incompleto" | "soma_100";

/** Os materiais por m² (× 10⁴ centavos), um por um e o total com os outros materiais; não depende da produção. */
export function materiaisDoServico(s: Servico): { total: number | null; porMaterial: Record<string, number | null> } {
  let total: bigint | null = big(s.outrosPorM2) * ESCALA;
  const porMaterial: Record<string, number | null> = {};
  for (const mat of s.materiais) {
    const v = materialPorM2(mat);
    porMaterial[mat.id] = v === null ? null : num(v);
    total = v === null || total === null ? null : total + v;
  }
  return { total: total === null ? null : num(total), porMaterial };
}

function porM2Fino(s: Servico, c: Config): { m: bigint; mo: bigint; epi: bigint; fx: bigint; equipeDia: bigint; pessoas: number } | MotivoSemPreco {
  if (!s.m2PorDia || s.m2PorDia <= 0) return "sem_producao";
  let m = big(s.outrosPorM2) * ESCALA;
  for (const mat of s.materiais) {
    const v = materialPorM2(mat);
    if (v === null) return "material_incompleto";
    m += v;
  }
  let equipeDia = 0n, pessoas = 0, empreitada = big(s.empreitadaPorM2) * ESCALA;
  for (const e of s.equipe) {
    const p = c.equipe.find((x) => x.id === e.profissional);
    if (!p) return "equipe_removida";
    if (p.forma === "m2") empreitada += big(p.valor) * ESCALA;
    equipeDia += custoDoDia(p, c.diasMes) * BigInt(e.quantidade);
    pessoas += e.quantidade;
  }
  const m2 = big(s.m2PorDia);
  const epiDia = big(s.epiPorPessoaDia) * ESCALA * BigInt(pessoas);
  return {
    m,
    mo: dividir(equipeDia * 100n, m2) + empreitada,
    epi: dividir(epiDia * 100n, m2),
    fx: dividir(fixoPorDiaFino(c) * 100n, m2),
    equipeDia, pessoas,
  };
}

export function custoPorM2(s: Servico, c: Config): PorM2 | MotivoSemPreco {
  const f = porM2Fino(s, c);
  if (typeof f === "string") return f;
  return {
    material: num(f.m), maoDeObra: num(f.mo), epi: num(f.epi), fixos: num(f.fx), total: num(f.m + f.mo + f.epi + f.fx),
    equipeDia: num(dividir(f.equipeDia, ESCALA)), pessoas: f.pessoas,
  };
}

// ── Os impostos da nota de serviço ──────────────────────────────────────────

/** Os impostos que podem sair de uma nota de serviço (os de mercadoria — ICMS, ICMS-ST, IPI — não entram). */
export const IMPOSTOS_DE_SERVICO: readonly ChaveImposto[] = ["das", "iss", "pis", "cofins", "irpj", "csll", "cbs", "ibs", "outros"];
const ehImpostoDeServico = (k: string): k is ChaveImposto => (IMPOSTOS_DE_SERVICO as readonly string[]).includes(k);

/** Os campos de imposto do regime da empresa, na ordem da tela (sem regime: todos os de serviço). */
export function impostosDoServico(regime: Regime | null): ChaveImposto[] {
  const doRegime = impostosDoRegime(regime);
  return IMPOSTOS_DE_SERVICO.filter((k) => doRegime.includes(k));
}

/** Os impostos padrão dos serviços: cada um no seu campo ou, nos custos salvos antes, o total como "Outros". */
export function impostosPadrao(c: Config): Impostos | null {
  if (c.impostosDetalhe) return c.impostosDetalhe;
  return c.impostos > 0 ? { outros: c.impostos } : null;
}

export type OrigemDoImpostoDoServico = "servico" | "padrao" | null;
export type ImpostosDoServico = { total: number; linhas: { chave: ChaveImposto; pontos: number | null; origem: OrigemDoImpostoDoServico }[] };

/** O que entra na conta: cada imposto do regime, o do serviço ou, se vazio, o padrão dos serviços. */
export function impostosEfetivos(s: Servico, c: Config, regime: Regime | null): ImpostosDoServico {
  const padrao = impostosPadrao(c);
  let total = 0;
  const linhas = impostosDoServico(regime).map((chave) => {
    const proprio = s.impostos?.[chave], herdado = padrao?.[chave];
    const origem: OrigemDoImpostoDoServico = proprio !== undefined ? "servico" : herdado !== undefined ? "padrao" : null;
    const pontos = origem === "servico" ? proprio! : origem === "padrao" ? herdado! : null;
    if (pontos !== null) total += pontos;
    return { chave, pontos, origem };
  });
  return { total, linhas };
}

// ── O que vem da Precificação de produtos e a forma de pagamento ───────────

/** O regime da empresa, as taxas de cada forma de pagamento e a forma padrão (da Precificação de produtos). */
export type Contexto = { regime: Regime | null; taxas: Taxas | null; forma: FormaDoOrcamento };
export const CONTEXTO_VAZIO: Contexto = { regime: null, taxas: null, forma: "pix" };

/** A forma de pagamento do preço sugerido: a do serviço, a padrão dos serviços ou a da Precificação. */
export const formaDoServico = (s: Servico, c: Config, ctx: Contexto): FormaDoOrcamento => s.forma ?? c.forma ?? ctx.forma;
export const taxaDaForma = (forma: FormaDoOrcamento, ctx: Contexto): number => (forma === "nenhuma" ? 0 : ctx.taxas?.[forma] ?? 0);

export type Percentuais = { impostos: number; taxa: number; comissao: number; reserva: number; margem: number; soma: number };

export function percentuais(c: Config, s: Servico, forma: FormaDoOrcamento, ctx: Contexto, margem: number | null): Percentuais {
  const impostos = impostosEfetivos(s, c, ctx.regime).total;
  const taxa = taxaDaForma(forma, ctx);
  const comissao = s.comissao ?? c.comissao, reserva = s.reserva ?? c.reserva;
  const m = margem ?? s.margem ?? c.margem;
  return { impostos, taxa, comissao, reserva, margem: m, soma: impostos + taxa + comissao + reserva + m };
}

/** O preço de tabela por m² (sem deslocamento, mínimo nem arredondamento), em centavos. */
export function precoDeTabela(s: Servico, c: Config, ctx: Contexto, forma: FormaDoOrcamento = formaDoServico(s, c, ctx)): number | null {
  const f = porM2Fino(s, c);
  if (typeof f === "string") return null;
  const p = percentuais(c, s, forma, ctx, null);
  if (p.soma >= CEM) return null;
  return num(dividir((f.m + f.mo + f.epi + f.fx) * C, BigInt(CEM - p.soma) * ESCALA));
}

// ── A calculadora do serviço: o preço sugerido por m², o lucro e o caminho de volta ──

export type Parte = { centavos: number; pontos: number };
export type SimulacaoPorM2 = {
  /** O preço praticado por m² e o que sai dele (centavos por m²). */
  preco: number; dv: number; lucro: number;
  /** A margem real (pontos-base; null sem preço) e o preço mínimo sem prejuízo (null: DV ≥ 100%). */
  margem: number | null; prejuizo: boolean; equilibrio: number | null;
  /** Praticado − sugerido (null sem sugerido). */
  diferenca: number | null; abaixoDoAlvo: boolean;
};
export type PrecificacaoDoServico = {
  status: Status;
  /** Por que não tem custo ou preço (null: tem). */
  motivo: MotivoSemPreco | null;
  /** As partes do custo por m² (× 10⁴ centavos) e a equipe; null quando falta um número. */
  porM2: PorM2 | null;
  /** Os materiais por m² (× 10⁴ centavos), que saem mesmo sem a produção por dia. */
  materiais: { total: number | null; porMaterial: Record<string, number | null> };
  forma: FormaDoOrcamento;
  impostos: ImpostosDoServico;
  percentuais: Percentuais;
  /** DV = impostos + taxa + comissão + reserva; ML = o lucro desejado (pontos-base). */
  dv: number; margem: number;
  /** Custo direto (material + mão de obra + EPI) e as despesas fixas, por m², em centavos. */
  custo: number; df: number;
  /** O preço sugerido por m² e o lucro dele, em centavos (null: sem custo ou com a trava). */
  preco: number | null; lucro: number | null;
  /** Markup multiplicador e divisor (× 10⁴) sobre o custo total (direto + fixo); o markup sobre esse custo (pontos-base). */
  multiplicador: number | null; divisor: number | null; markupSobreCusto: number | null;
  /** O preço sugerido fatiado: custo direto + DV + DF + lucro = preço, centavo a centavo. */
  partes: { custo: Parte; dv: Parte; df: Parte; lucro: Parte } | null;
  /** O preço sugerido por m² em cada forma de pagamento. */
  porForma: { forma: FormaDoOrcamento; taxa: number; preco: number | null }[];
  /** O valor mínimo do serviço e até quantos m² (× 100) ele vale no lugar do preço por m² (sem o deslocamento). */
  minimo: number; minimoAte: number | null;
  praticado: number | null;
  sim: SimulacaoPorM2 | null;
};

const FORMAS_DO_SERVICO: readonly FormaDoOrcamento[] = ["credito", "debito", "pix", "nenhuma"];

/** O lucro por m² a um preço (centavos), com a DV fatiada do preço. */
function lucroPorM2(preco: number, custoTotal: number, dv: number): number {
  return preco - custoTotal - num(dividir(BigInt(preco) * BigInt(dv), C));
}

/**
 * A calculadora do serviço, como a de produtos: o preço por m² que paga o custo direto,
 * as despesas fixas por m², as variáveis (impostos, taxa, comissão, reserva) e ainda deixa
 * o lucro desejado; e, a um preço praticado, o caminho de volta.
 */
export function precificarServico(s: Servico, c: Config, ctx: Contexto): PrecificacaoDoServico {
  const forma = formaDoServico(s, c, ctx);
  const p = percentuais(c, s, forma, ctx, null);
  const impostos = impostosEfetivos(s, c, ctx.regime);
  const dv = p.impostos + p.taxa + p.comissao + p.reserva, margem = p.margem;
  const materiais = materiaisDoServico(s);
  const minimo = s.precoMinimo ?? c.precoMinimo ?? 0;
  const praticado = s.precoPraticado && s.precoPraticado > 0 ? s.precoPraticado : null;
  const base = {
    forma, impostos, percentuais: p, dv, margem, materiais, minimo, praticado,
    preco: null, lucro: null, multiplicador: null, divisor: null, markupSobreCusto: null, partes: null, minimoAte: null,
  };
  const f = porM2Fino(s, c);
  if (typeof f === "string") {
    return { ...base, status: "sem_custo", motivo: f, porM2: null, custo: 0, df: 0, porForma: FORMAS_DO_SERVICO.map((x) => ({ forma: x, taxa: taxaDaForma(x, ctx), preco: null })), sim: null };
  }
  const porM2 = custoPorM2(s, c) as PorM2;
  const direto = f.m + f.mo + f.epi;
  const custo = num(dividir(direto, ESCALA)), df = num(dividir(f.fx, ESCALA));
  const total = custo + df;
  const sugerido = (soma: number): number | null =>
    soma >= CEM || direto + f.fx <= 0n ? null : num(dividir((direto + f.fx) * C, BigInt(CEM - soma) * ESCALA));
  const porForma = FORMAS_DO_SERVICO.map((x) => {
    const taxa = taxaDaForma(x, ctx);
    return { forma: x, taxa, preco: sugerido(p.soma - p.taxa + taxa) };
  });
  // O caminho de volta, a um preço praticado.
  const simular = (preco: number | null): SimulacaoPorM2 | null => {
    if (!praticado) return null;
    const dvR = num(dividir(BigInt(praticado) * BigInt(dv), C));
    const lucro = praticado - total - dvR;
    let equilibrio: number | null = null;
    if (total <= 0) equilibrio = 0;
    else if (dv < CEM) {
      // O ponto exato (lucro zero), e o ajuste fino pelo arredondamento da DV.
      let q = num((BigInt(total) * C + BigInt(CEM - dv) - 1n) / BigInt(CEM - dv));
      for (let i = 0; i < 6 && lucroPorM2(q, total, dv) < 0; i++) q++;
      for (let i = 0; i < 6 && q > 0 && lucroPorM2(q - 1, total, dv) >= 0; i++) q--;
      equilibrio = q;
    }
    const m = num(dividir(BigInt(lucro) * C, BigInt(praticado)));
    return { preco: praticado, dv: dvR, lucro, margem: m, prejuizo: lucro < 0, equilibrio, diferenca: preco === null ? null : praticado - preco, abaixoDoAlvo: m < margem };
  };
  if (direto + f.fx <= 0n) {
    return { ...base, status: "sem_custo", motivo: null, porM2, custo, df, porForma, sim: simular(null) };
  }
  const preco = sugerido(p.soma);
  if (preco === null || preco > MAX_CENTAVOS) {
    const sim = simular(null);
    return { ...base, status: "impossivel", motivo: "soma_100", porM2, custo, df, porForma, sim };
  }
  if (preco <= 0 || total <= 0) {
    // Menos de meio centavo por m²: não há o que precificar.
    return { ...base, status: "sem_custo", motivo: null, porM2, custo, df, porForma, sim: simular(null) };
  }
  const dvR = num(dividir(BigInt(preco) * BigInt(dv), C));
  const lucro = preco - total - dvR;
  const resto = BigInt(CEM - p.soma);
  // As fatias em % do preço somam 100%: DV e ML como pedidos; o resto entre o custo direto e a DF.
  const livre = CEM - p.soma;
  const dfP = custo <= 0 ? livre : df <= 0 ? 0 : Math.max(0, Math.min(livre, num(dividir(BigInt(df) * C, BigInt(preco)))));
  const custoP = livre - dfP;
  const sim = simular(preco);
  const status: Status = !sim ? "sem_preco" : sim.prejuizo ? "prejuizo" : sim.abaixoDoAlvo ? "abaixo" : "ok";
  return {
    ...base, status, motivo: null, porM2, custo, df, porForma, sim,
    preco, lucro,
    multiplicador: num(dividir(C * C, resto)),
    divisor: CEM - p.soma,
    markupSobreCusto: num(dividir(BigInt(preco - total) * C, BigInt(total))),
    partes: {
      custo: { centavos: custo, pontos: custoP },
      dv: { centavos: dvR, pontos: dv },
      df: { centavos: df, pontos: dfP },
      lucro: { centavos: lucro, pontos: margem },
    },
    // A área (× 100) em que o preço por m² alcança o valor mínimo.
    minimoAte: minimo > 0 ? num((BigInt(minimo) * 100n + BigInt(preco) - 1n) / BigInt(preco)) : null,
  };
}

export type Resultado =
  | { ok: false; motivo: MotivoSemPreco; porM2: PorM2 | null }
  | {
      ok: true;
      porM2: PorM2;
      /** Área de tempo (× 100) e os dias de serviço. */
      areaDeTempo: number;
      dias: number;
      /** O custo do serviço, parte a parte, em centavos (somam o total, centavo a centavo). */
      custos: { material: number; maoDeObra: number; epi: number; fixos: number; deslocamento: number; outros: number; total: number };
      percentuais: Percentuais;
      /** O preço fatiado: custo + imposto + taxa + comissão + reserva + lucro = preço. */
      partes: { impostos: number; taxa: number; comissao: number; reserva: number; lucro: number };
      precoCalculado: number;
      preco: number;
      precoM2: number;
      minimoAplicado: boolean;
      arredondado: boolean;
      /** Markup divisor e multiplicador × 10⁴; a margem que de fato sobrou (pontos-base). */
      divisor: number;
      multiplicador: number;
      margemReal: number;
    };

export function orcar(s: Servico, c: Config, pedido: Pedido, ctx: Contexto): Resultado {
  const f = porM2Fino(s, c);
  if (typeof f === "string") return { ok: false, motivo: f, porM2: null };
  const porM2 = custoPorM2(s, c) as PorM2;
  if (!pedido.area || pedido.area <= 0) return { ok: false, motivo: "sem_area", porM2 };
  const p = percentuais(c, s, pedido.forma, ctx, pedido.margem);
  if (p.soma >= CEM) return { ok: false, motivo: "soma_100", porM2 };

  const area = BigInt(pedido.area);
  const areaDeTempo = dividir(area * (C + big(pedido.dificuldade)), C);
  const m2 = big(s.m2PorDia);
  const dias = Math.max(1, num((areaDeTempo + m2 - 1n) / m2));
  // × 10⁴ centavos × m² (× 100) → centavos: ÷ (10⁴ × 100)
  const cent = (porM2Fino: bigint, a: bigint) => num(dividir(porM2Fino * a, ESCALA * 100n));
  const material = cent(f.m, area);
  const maoDeObra = cent(f.mo, areaDeTempo);
  const epi = cent(f.epi, areaDeTempo);
  const fixos = cent(f.fx, areaDeTempo);
  const deslocamento = num(dividir(custoKmFino(c) * big(pedido.km) * BigInt(dias), ESCALA * 100n));
  const outros = Math.max(0, Math.trunc(pedido.outros || 0));
  const total = material + maoDeObra + epi + fixos + deslocamento + outros;

  const precoCalculado = num(dividir(BigInt(total) * C, BigInt(CEM - p.soma)));
  const minimo = s.precoMinimo ?? c.precoMinimo ?? 0;
  let preco = precoCalculado;
  const minimoAplicado = minimo > 0 && preco < minimo;
  if (minimoAplicado) preco = minimo;
  const passo = c.arredondar > 0 ? c.arredondar : 0;
  const antes = preco;
  if (passo) preco = Math.ceil(preco / passo) * passo;
  const arredondado = preco !== antes;

  const fatia = (pt: number) => num(dividir(BigInt(preco) * BigInt(pt), C));
  const partes = { impostos: fatia(p.impostos), taxa: fatia(p.taxa), comissao: fatia(p.comissao), reserva: fatia(p.reserva), lucro: 0 };
  partes.lucro = preco - total - partes.impostos - partes.taxa - partes.comissao - partes.reserva;
  return {
    ok: true, porM2, areaDeTempo: num(areaDeTempo), dias,
    custos: { material, maoDeObra, epi, fixos, deslocamento, outros, total },
    percentuais: p, partes, precoCalculado, preco,
    precoM2: num(dividir(BigInt(preco) * 100n, area)),
    minimoAplicado, arredondado,
    divisor: CEM - p.soma,
    multiplicador: num(dividir(C * C, BigInt(CEM - p.soma))),
    margemReal: preco > 0 ? num(dividir(BigInt(partes.lucro) * C, BigInt(preco))) : 0,
  };
}

// ── A leitura do que chega da tela ──────────────────────────────────────────

type Lido<T> = { ok: true; valor: T } | { ok: false; erro: string };
const RE_ID = /^[A-Za-z0-9_-]{1,24}$/;
let contador = 0;
const novoId = () => `i${Date.now().toString(36)}${(contador++).toString(36)}`;
const texto = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const idDe = (v: unknown) => (typeof v === "string" && RE_ID.test(v) ? v : novoId());

function dinheiro(v: unknown, campo: string, vazio: number | null = 0): Lido<number | null> {
  const n = lerCentavos(v);
  if (n === null) return { ok: true, valor: vazio };
  return Number.isNaN(n) ? { ok: false, erro: `${campo}: informe um valor em reais.` } : { ok: true, valor: n };
}
function pct(v: unknown, campo: string, vazio: number | null = 0, max = CEM): Lido<number | null> {
  const n = max === CEM ? lerPontos(v) : lerDecimal(v, 2);
  if (n === null) return { ok: true, valor: vazio };
  return Number.isNaN(n) || n < 0 || n > max ? { ok: false, erro: `${campo}: informe um percentual de 0% a ${max / 100}%.` } : { ok: true, valor: n };
}
/** Quantidade com 2 casas, de `min` a `max` (já × 100). */
function qtd(v: unknown, campo: string, min: number, max: number, vazio: number | null): Lido<number | null> {
  const n = lerDecimal(v, 2);
  if (n === null) return { ok: true, valor: vazio };
  return Number.isNaN(n) || n < min || n > max ? { ok: false, erro: `${campo}: informe um número de ${min / 100} a ${(max / 100).toLocaleString("pt-BR")}.` } : { ok: true, valor: n };
}
function inteiro(v: unknown, campo: string, min: number, max: number, vazio: number): Lido<number> {
  if (v === undefined || v === null || v === "") return { ok: true, valor: vazio };
  const n = typeof v === "number" ? v : Number(String(v).trim());
  return Number.isInteger(n) && n >= min && n <= max ? { ok: true, valor: n } : { ok: false, erro: `${campo}: informe um número inteiro de ${min} a ${max}.` };
}
const lista = (v: unknown, max: number): unknown[] | null => (Array.isArray(v) && v.length <= max ? v : v === undefined || v === null ? [] : null);
const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Os impostos que chegaram da tela ({ iss: "5", pis: "0,65", das: "" }): só os de serviço; vazio fica de fora. */
function lerImpostosDeServico(v: unknown, campo: string): Lido<Impostos | null> {
  if (v === undefined || v === null || v === "") return { ok: true, valor: null };
  if (typeof v !== "object" || Array.isArray(v)) return { ok: false, erro: `${campo}: mande um campo por imposto (ex.: { "iss": "5" }).` };
  const out: Impostos = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (!ehImpostoDeServico(k)) return { ok: false, erro: `${campo}: "${k.slice(0, 20)}" não é imposto de nota de serviço.` };
    const p = x === undefined || x === null || x === "" ? null : lerPontos(x);
    if (p === null) continue;
    if (Number.isNaN(p)) return { ok: false, erro: `${nomeDoImposto(k)}: informe um percentual de 0% a 100%.` };
    out[k] = p;
  }
  return { ok: true, valor: Object.keys(out).length ? out : null };
}
const lerForma = (v: unknown): FormaDoOrcamento | null => (v === "nenhuma" || ehForma(v) ? (v as FormaDoOrcamento) : null);
/** Os impostos guardados, só os de serviço (o que não for some). */
function impostosGuardados(v: unknown): Impostos | null {
  const d = lerImpostosGuardados(v);
  if (!d) return null;
  const out: Impostos = {};
  for (const k of IMPOSTOS_DE_SERVICO) if (d[k] !== undefined) out[k] = d[k];
  return Object.keys(out).length ? out : null;
}

/** A configuração que chegou da tela (textos como "3.200,00" e "30"), já validada. */
export function lerConfig(corpo: unknown): Lido<Config> {
  const b = obj(corpo);
  const equipe: Profissional[] = [];
  const le = lista(b.equipe, 30);
  if (!le) return { ok: false, erro: "Equipe: até 30 profissionais." };
  for (const [i, x] of le.entries()) {
    const o = obj(x);
    const funcao = texto(o.funcao, 60) || `Profissional ${i + 1}`;
    const forma: FormaDePagar = o.forma === "diaria" ? "diaria" : o.forma === "m2" ? "m2" : "mensal";
    const valor = dinheiro(o.valor, `${funcao}: ${forma === "diaria" ? "diária" : forma === "m2" ? "valor por m²" : "salário"}`);
    if (!valor.ok) return valor;
    const enc = pct(o.encargos, `${funcao}: encargos`, 0, 20_000);
    if (!enc.ok) return enc;
    const extras = dinheiro(o.extras, `${funcao}: extras`);
    if (!extras.ok) return extras;
    equipe.push({ id: idDe(o.id), funcao, forma, valor: valor.valor ?? 0, encargos: forma === "mensal" ? enc.valor ?? 0 : 0, extras: extras.valor ?? 0 });
  }
  const fixos: CustoFixo[] = [];
  const lf = lista(b.fixos, 80);
  if (!lf) return { ok: false, erro: "Custos fixos: até 80 linhas." };
  for (const x of lf) {
    const o = obj(x);
    const nome = texto(o.nome, 80);
    const valor = dinheiro(o.valor, nome || "Custo fixo");
    if (!valor.ok) return valor;
    if (!nome && !valor.valor) continue;
    const categoria = (typeof o.categoria === "string" && o.categoria in CATEGORIAS_FIXAS ? o.categoria : "outros") as CategoriaFixa;
    fixos.push({ id: idDe(o.id), categoria, nome: nome || "Sem nome", valor: valor.valor ?? 0 });
  }
  const equipamentos: Equipamento[] = [];
  const lq = lista(b.equipamentos, 50);
  if (!lq) return { ok: false, erro: "Máquinas: até 50." };
  for (const x of lq) {
    const o = obj(x);
    const nome = texto(o.nome, 80);
    const compra = dinheiro(o.compra, `${nome || "Máquina"}: quanto pagou`);
    if (!compra.ok) return compra;
    const revenda = dinheiro(o.revenda, `${nome || "Máquina"}: por quanto vende`);
    if (!revenda.ok) return revenda;
    const meses = inteiro(o.meses, `${nome || "Máquina"}: meses de uso`, 1, 600, 60);
    if (!meses.ok) return meses;
    if (!nome && !compra.valor) continue;
    equipamentos.push({ id: idDe(o.id), nome: nome || "Máquina", compra: compra.valor ?? 0, revenda: revenda.valor ?? 0, meses: meses.valor });
  }
  const kmPorLitro = qtd(b.kmPorLitro, "Km por litro", 1, 10_000, null);
  if (!kmPorLitro.ok) return kmPorLitro;
  const precoLitro = dinheiro(b.precoLitro, "Preço do litro", null);
  if (!precoLitro.ok) return precoLitro;
  const extraPorKm = dinheiro(b.extraPorKm, "Gasto extra por km", null);
  if (!extraPorKm.ok) return extraPorKm;
  const diasMes = inteiro(b.diasMes, "Dias trabalhados no mês", 1, 31, 22);
  if (!diasMes.ok) return diasMes;
  const equipes = inteiro(b.equipes, "Equipes ao mesmo tempo", 1, 50, 1);
  if (!equipes.ok) return equipes;
  const ocupacao = pct(b.ocupacao, "Dias com serviço", 8_000);
  if (!ocupacao.ok) return ocupacao;
  if (!ocupacao.valor) return { ok: false, erro: "Dias com serviço: informe um percentual maior que zero." };
  const campos: Record<"impostos" | "comissao" | "reserva" | "margem", string> = {
    impostos: "Imposto da nota", comissao: "Comissão", reserva: "Reserva para garantia", margem: "Lucro",
  };
  const pcts = {} as Record<keyof typeof campos, number>;
  for (const [k, nome] of Object.entries(campos) as [keyof typeof campos, string][]) {
    if (k === "impostos" && Object.prototype.hasOwnProperty.call(b, "impostosDetalhe")) continue;
    const v = pct(b[k], nome, k === "margem" ? 2_000 : 0);
    if (!v.ok) return v;
    pcts[k] = v.valor ?? 0;
  }
  // Os impostos um por um (a tela da melhorias-44); a de antes mandava só o total.
  let impostosDetalhe: Impostos | null = null;
  if (Object.prototype.hasOwnProperty.call(b, "impostosDetalhe")) {
    const d = lerImpostosDeServico(b.impostosDetalhe, "Impostos da nota");
    if (!d.ok) return d;
    impostosDetalhe = d.valor;
    pcts.impostos = Object.values(d.valor ?? {}).reduce((a, x) => a + (x ?? 0), 0);
    if (pcts.impostos > CEM) return { ok: false, erro: "Os impostos da nota somam mais de 100%." };
  }
  const precoMinimo = dinheiro(b.precoMinimo, "Valor mínimo do serviço");
  if (!precoMinimo.ok) return precoMinimo;
  const arredondar = [0, 100, 500, 1000].includes(Number(b.arredondar)) ? Number(b.arredondar) : 0;
  return {
    ok: true,
    valor: {
      equipe, fixos, equipamentos,
      kmPorLitro: kmPorLitro.valor, precoLitro: precoLitro.valor, extraPorKm: extraPorKm.valor,
      diasMes: diasMes.valor, equipes: equipes.valor, ocupacao: ocupacao.valor,
      ...pcts, impostosDetalhe, forma: lerForma(b.forma), precoMinimo: precoMinimo.valor ?? 0, arredondar,
    },
  };
}

/** A configuração guardada no banco (já em inteiros); o que faltar vem do vazio. */
export function configGuardada(v: unknown): Config {
  const o = obj(v);
  const c = { ...CONFIG_VAZIA, ...o } as Config;
  for (const k of ["equipe", "fixos", "equipamentos"] as const) if (!Array.isArray(c[k])) (c as Record<string, unknown>)[k] = [];
  c.impostosDetalhe = impostosGuardados(o.impostosDetalhe);
  c.forma = lerForma(o.forma);
  return c;
}

/** Um serviço guardado no banco (os campos que a versão de antes não tinha vêm vazios). */
export function servicoGuardado(nome: string, dados: unknown): Servico {
  const d = obj(dados) as Partial<Servico>;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : null);
  return {
    nome, descricao: typeof d.descricao === "string" ? d.descricao : "",
    materiais: Array.isArray(d.materiais) ? d.materiais : [],
    outrosPorM2: n(d.outrosPorM2) ?? 0, equipe: Array.isArray(d.equipe) ? d.equipe : [],
    m2PorDia: n(d.m2PorDia) ?? 0, epiPorPessoaDia: n(d.epiPorPessoaDia) ?? 0,
    empreitadaPorM2: n(d.empreitadaPorM2) ?? SERVICO_EXTRAS.empreitadaPorM2,
    margem: n(d.margem), precoMinimo: n(d.precoMinimo),
    impostos: impostosGuardados(d.impostos), comissao: n(d.comissao), reserva: n(d.reserva),
    forma: lerForma(d.forma), precoPraticado: n(d.precoPraticado),
  };
}

/**
 * Um serviço que chegou da tela, já validado (a equipe precisa existir na configuração).
 * `rascunho`: a calculadora ao vivo — sem nome, sem a produção por dia ou com um material
 * pela metade ainda dá resposta (a conta diz o que falta, em vez de recusar).
 */
export function lerServico(corpo: unknown, c: Config, opcoes: { rascunho?: boolean } = {}): Lido<Servico> {
  const b = obj(corpo);
  const rascunho = opcoes.rascunho === true;
  const nome = texto(b.nome, 80);
  if (!nome && !rascunho) return { ok: false, erro: "Dê um nome ao serviço (ex.: Pintura interna, 2 demãos)." };
  const materiais: Material[] = [];
  const lm = lista(b.materiais, 30);
  if (!lm) return { ok: false, erro: "Materiais: até 30." };
  for (const x of lm) {
    const o = obj(x);
    const nomeM = texto(o.nome, 80) || "Material";
    const modo: ModoMaterial = o.modo === "dilui" ? "dilui" : "rende";
    const preco = dinheiro(o.preco, `${nomeM}: preço`);
    if (!preco.ok) return preco;
    const rende = qtd(o.rende, `${nomeM}: m² que rende`, 1, 100_000_000, null);
    if (!rende.ok) return rende;
    const volume = qtd(o.volume, `${nomeM}: ml da embalagem`, 1, 100_000_000, null);
    if (!volume.ok) return volume;
    const dose = qtd(o.dose, `${nomeM}: ml por litro`, 1, 100_000_000, null);
    if (!dose.ok) return dose;
    const cobre = qtd(o.cobre, `${nomeM}: m² por litro`, 1, 100_000_000, null);
    if (!cobre.ok) return cobre;
    const demaos = inteiro(o.demaos, `${nomeM}: demãos`, 1, 20, 1);
    if (!demaos.ok) return demaos;
    const perda = pct(o.perda, `${nomeM}: perda`);
    if (!perda.ok) return perda;
    const m: Material = { id: idDe(o.id), nome: nomeM, modo, preco: preco.valor ?? 0, rende: rende.valor, volume: volume.valor, dose: dose.valor, cobre: cobre.valor, demaos: demaos.valor, perda: perda.valor ?? 0 };
    if (materialPorM2(m) === null && !rascunho) {
      return { ok: false, erro: modo === "dilui"
        ? `${nomeM}: preencha os ml da embalagem, os ml por litro de água e quantos m² 1 litro da mistura cobre.`
        : `${nomeM}: preencha quantos m² uma embalagem rende por demão.` };
    }
    materiais.push(m);
  }
  const outros = dinheiro(b.outrosPorM2, "Outros materiais por m²");
  if (!outros.ok) return outros;
  const equipe: Servico["equipe"] = [];
  const lq = lista(b.equipe, 30);
  if (!lq) return { ok: false, erro: "Equipe do serviço: até 30." };
  for (const x of lq) {
    const o = obj(x);
    const id = typeof o.profissional === "string" ? o.profissional.slice(0, 24) : "";
    if (!c.equipe.some((p) => p.id === id) && !rascunho) return { ok: false, erro: "Um profissional da equipe deste serviço não existe mais em Estrutura da empresa › Equipe." };
    const q = inteiro(o.quantidade, "Quantidade de profissionais", 1, 50, 1);
    if (!q.ok) return q;
    if (id && !equipe.some((e) => e.profissional === id)) equipe.push({ profissional: id, quantidade: q.valor });
  }
  const m2PorDia = qtd(b.m2PorDia, "m² prontos por dia", 1, 100_000_000, null);
  if (!m2PorDia.ok) return m2PorDia;
  if (!m2PorDia.valor && !rascunho) return { ok: false, erro: "Informe quantos m² prontos a equipe entrega por dia." };
  const epi = dinheiro(b.epiPorPessoaDia, "EPI descartável por pessoa");
  if (!epi.ok) return epi;
  const empreitada = dinheiro(b.empreitadaPorM2, "Mão de obra por m² (empreitada)");
  if (!empreitada.ok) return empreitada;
  const margem = pct(b.margem, "Lucro desejado deste serviço", null);
  if (!margem.ok) return margem;
  const precoMinimo = dinheiro(b.precoMinimo, "Valor mínimo deste serviço", null);
  if (!precoMinimo.ok) return precoMinimo;
  const impostos = lerImpostosDeServico(b.impostos, "Impostos deste serviço");
  if (!impostos.ok) return impostos;
  const comissao = pct(b.comissao, "Comissão deste serviço", null);
  if (!comissao.ok) return comissao;
  const reserva = pct(b.reserva, "Reserva para garantia deste serviço", null);
  if (!reserva.ok) return reserva;
  const praticado = dinheiro(b.precoPraticado, "Preço praticado por m²", null);
  if (!praticado.ok) return praticado;
  return {
    ok: true,
    valor: {
      nome, descricao: texto(b.descricao, 2000), materiais, outrosPorM2: outros.valor ?? 0, equipe,
      m2PorDia: m2PorDia.valor ?? 0, epiPorPessoaDia: epi.valor ?? 0, empreitadaPorM2: empreitada.valor ?? 0,
      margem: margem.valor, precoMinimo: precoMinimo.valor,
      impostos: impostos.valor, comissao: comissao.valor, reserva: reserva.valor, forma: lerForma(b.forma),
      precoPraticado: praticado.valor ? praticado.valor : null,
    },
  };
}

/** O que muda a cada orçamento, já validado. */
export function lerPedido(corpo: unknown): Lido<Pedido> {
  const b = obj(corpo);
  const area = qtd(b.area, "Área", 1, 1_000_000_000, null);
  if (!area.ok) return area;
  if (!area.valor) return { ok: false, erro: "Informe a área em m²." };
  const dificuldade = pct(b.dificuldade, "Dificuldade", 0, 20_000);
  if (!dificuldade.ok) return dificuldade;
  const km = qtd(b.km, "Km por dia", 0, 1_000_000, 0);
  if (!km.ok) return km;
  const outros = dinheiro(b.outros, "Outros custos do serviço");
  if (!outros.ok) return outros;
  const forma: FormaDoOrcamento = b.forma === "nenhuma" || ehForma(b.forma) ? (b.forma as FormaDoOrcamento) : "pix";
  const margem = pct(b.margem, "Lucro deste orçamento", null);
  if (!margem.ok) return margem;
  return { ok: true, valor: { area: area.valor, dificuldade: dificuldade.valor ?? 0, km: km.valor ?? 0, outros: outros.valor ?? 0, forma, margem: margem.valor } };
}

export const MOTIVOS: Record<MotivoSemPreco, string> = {
  sem_producao: "Informe quantos m² prontos a equipe entrega por dia.",
  sem_area: "Informe a área em m².",
  equipe_removida: "Um profissional deste serviço não existe mais em Estrutura da empresa › Equipe: escolha a equipe de novo.",
  material_incompleto: "Falta um número em um material (quanto rende ou a diluição).",
  soma_100: "Imposto, taxa, comissão, reserva e lucro somam 100% ou mais: não existe preço que cubra isso. Baixe algum deles.",
};

export { MAX_CENTAVOS };
