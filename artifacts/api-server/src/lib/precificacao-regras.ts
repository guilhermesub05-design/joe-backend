// ─────────────────────────────────────────────────────────────────────────────
// Precificação — o preço de venda que garante o lucro líquido real (regras, puras)
//
//   Custo bruto           = custo de aquisição + frete de entrada
//   DV                    = impostos + comissão + taxas de recebimento + frete de saída
//   Σ                     = DV + DF + ML                      (% do preço de venda)
//   Markup multiplicador  = 100 / (100 − Σ)
//   Markup divisor        = (100 − Σ) / 100
//   Preço sugerido        = custo bruto × multiplicador  =  custo bruto ÷ divisor
//   Σ ≥ 100%              → não existe preço (a trava de segurança)
//
// E o caminho de volta (o simulador): a um preço praticado P, saem de P a DV e a
// DF; o que sobra depois do custo bruto é o lucro, e lucro ÷ P é a margem real.
//
// Markup é sobre o CUSTO; margem é sobre o PREÇO. Custa 70 e vende por 140: o
// markup é 100% (140 = 70 + 100% de 70), a margem bruta é 50% (70 de 140).
//
// A conta é exata: dinheiro em centavos e percentuais em pontos-base (1% = 100),
// sempre inteiros; as divisões arredondam o meio centavo para longe do zero, em
// BigInt — sem o 0,1 + 0,2 = 0,30000000000000004 do ponto flutuante. A tela tem
// as MESMAS funções em JavaScript (public/index.html, prc*); um teste compara as
// duas em milhares de casos (matriz/precificacao-paridade.mjs).
// ─────────────────────────────────────────────────────────────────────────────

/** 100% em pontos-base. */
export const CEM = 10_000;
/** numeric(15,2): 9.999.999.999.999,99 é o maior valor que o banco guarda. */
export const MAX_CENTAVOS = 999_999_999_999_999;

export type Entradas = {
  /** Custo de aquisição, em centavos. */
  custo: number | null;
  /** Frete / logística de entrada, em centavos. */
  frete: number | null;
  /** Despesas variáveis, em pontos-base. */
  impostos: number | null;
  comissao: number | null;
  taxas: number | null;
  freteSaida: number | null;
  /** Despesas fixas (a parte do custo da estrutura que o produto cobre), em pontos-base. */
  df: number | null;
  /** A margem de lucro real pretendida, em pontos-base. */
  margem: number | null;
};

/**
 * Os percentuais que valem para o produto que deixa o campo vazio. `impostos`
 * é o total de antes dos campos separados (só lido, vira "Outros impostos");
 * hoje os impostos vêm um a um em `detalhe`, filtrados pelo `regime`. Do mesmo
 * jeito, `taxas` é a taxa única de antes (vira a do crédito): hoje elas vêm por
 * forma de pagamento em `taxasDetalhe`, e `forma` diz qual entra no preço.
 * `categorias` guarda os impostos de cada categoria de produto.
 */
export type Padrao = {
  impostos: number | null; taxas: number | null; freteSaida: number | null; df: number | null; margem: number | null;
  regime: Regime | null; detalhe: Impostos | null;
  taxasDetalhe: Taxas | null; forma: FormaPagamento | null; categorias: Categorias | null;
};
export const PADRAO_VAZIO: Padrao = { impostos: null, taxas: null, freteSaida: null, df: null, margem: null, regime: null, detalhe: null, taxasDetalhe: null, forma: null, categorias: null };

export type Parte = { centavos: number; pontos: number };

export type Calculo = {
  custoBruto: number;
  dv: number; df: number; margem: number; soma: number;
  ok: boolean;
  motivo: null | "sem_custo" | "soma_100" | "preco_alto";
  preco: number | null;
  lucro: number | null;
  /** Markup multiplicador × 10⁴ (2,0000× → 20000). */
  multiplicador: number | null;
  /** Markup divisor × 10⁴ (0,5650 → 5650). */
  divisor: number | null;
  /** Markup sobre o custo, em pontos-base (100% → 10000). */
  markupSobreCusto: number | null;
  /** O preço sugerido fatiado: custo bruto, DV, DF e lucro (somam o preço, centavo a centavo). */
  partes: { custo: Parte; dv: Parte; df: Parte; lucro: Parte } | null;
};

export type Simulacao = {
  preco: number;
  dv: number; df: number;
  /** O que sobra (negativo = prejuízo por venda), em centavos. */
  lucro: number;
  /** Lucro ÷ preço, em pontos-base (pode ser negativa); null com preço zero. */
  margem: number | null;
  prejuizo: boolean;
  /** O menor preço sem prejuízo (lucro ≥ 0); null quando DV + DF já passam de 100%. */
  equilibrio: number | null;
  /** Praticado − sugerido, em centavos (null sem preço sugerido). */
  diferenca: number | null;
  abaixoDoAlvo: boolean;
};

export type Status = "sem_custo" | "impossivel" | "sem_preco" | "prejuizo" | "abaixo" | "ok";

// ── Ler o que a pessoa digitou ──────────────────────────────────────────────
/**
 * Um decimal exato, em inteiros de 10^-casas: "1.234,56", "1234.56", "R$ 1.234,5",
 * 1234.56 → 123456 (casas = 2). Vazio → null; ilegível → NaN. Texto segue a
 * regra brasileira (a mesma de lib/planilha.ts): com ponto e vírgula, o último é
 * o decimal; só vírgula com 1 ou 2 casas é decimal; só ponto com 3 casas é milhar.
 * Número de JavaScript é lido pela forma decimal dele (1.005 → "1.005"), sem
 * passar por multiplicação em ponto flutuante. Arredonda a casa seguinte meio
 * para cima.
 */
export function lerDecimal(v: unknown, casas: number): number | null {
  if (v === undefined || v === null) return null;
  let s: string;
  let ehNumero = false;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return NaN;
    s = /e/i.test(String(v)) ? v.toFixed(casas + 6) : String(v);
    ehNumero = true;
  } else if (typeof v === "string") s = v;
  else return NaN;
  s = s.trim().replace(/^r\$/i, "").replace(/\s+/g, "");
  if (s === "") return null;
  let negativo = false;
  if (s.startsWith("-")) { negativo = true; s = s.slice(1); }
  if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return NaN;
  let inteiro: string, fracao: string;
  if (ehNumero) {
    if (s.includes(",")) return NaN;
    [inteiro, fracao = ""] = s.split(".");
  } else {
    const virgula = s.lastIndexOf(","), ponto = s.lastIndexOf(".");
    if (virgula > -1 && ponto > -1) {
      const dec = Math.max(virgula, ponto), mil = virgula > ponto ? "." : ",";
      inteiro = s.slice(0, dec); fracao = s.slice(dec + 1);
      if (fracao.includes(".") || fracao.includes(",")) return NaN;
      const grupos = inteiro.split(mil);
      if (grupos.some((g, i) => (i === 0 ? !/^\d{1,3}$/.test(g) : !/^\d{3}$/.test(g)))) return NaN;
      inteiro = grupos.join("");
    } else if (virgula > -1 || ponto > -1) {
      const sep = virgula > -1 ? "," : ".";
      const partes = s.split(sep);
      const casasDepois = partes[partes.length - 1]!.length;
      // "0,125" e "0.125" não são milhar: grupo de milhar não começa em zero.
      const zero = partes[0] === "" || partes[0] === "0";
      const decimal = partes.length === 2 && (zero || (sep === "," ? casasDepois >= 1 && casasDepois <= 2 : casasDepois !== 3));
      if (decimal) { inteiro = partes[0]!; fracao = partes[1]!; }
      else {
        if (partes.some((g, i) => (i === 0 ? !/^\d{1,3}$/.test(g) : !/^\d{3}$/.test(g)))) return NaN;
        inteiro = partes.join(""); fracao = "";
      }
    } else { inteiro = s; fracao = ""; }
  }
  if (!/^\d*$/.test(inteiro) || !/^\d*$/.test(fracao)) return NaN;
  const f = fracao.padEnd(casas + 1, "0");
  let n = BigInt(inteiro || "0") * 10n ** BigInt(casas) + BigInt(f.slice(0, casas) || "0");
  if (Number(f[casas]) >= 5) n += 1n;
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) return NaN;
  const r = Number(n);
  return negativo ? (r === 0 ? 0 : -r) : r;
}

/** Reais → centavos, de 0 a 9.999.999.999.999,99. Vazio → null; fora disso → NaN. */
export function lerCentavos(v: unknown): number | null {
  const n = lerDecimal(v, 2);
  if (n === null) return null;
  return Number.isNaN(n) || n < 0 || n > MAX_CENTAVOS ? NaN : n;
}

/** Percentual → pontos-base, de 0% a 100%. Vazio → null; fora disso → NaN. */
export function lerPontos(v: unknown): number | null {
  const n = lerDecimal(v, 2);
  if (n === null) return null;
  return Number.isNaN(n) || n < 0 || n > CEM ? NaN : n;
}

// ── A conta ─────────────────────────────────────────────────────────────────
/** a ÷ b, com o meio para longe do zero (b > 0). */
function dividir(a: bigint, b: bigint): bigint {
  const neg = a < 0n, x = neg ? -a : a;
  const q = (2n * x + b) / (2n * b);
  return neg ? -q : q;
}

const ou0 = (n: number | null | undefined) => (typeof n === "number" && Number.isFinite(n) ? n : 0);

/** As entradas do produto, com os percentuais vazios vindos do padrão da empresa. */
export function comPadrao(e: Entradas, p: Padrao | null | undefined): Entradas {
  const q = p ?? PADRAO_VAZIO;
  return {
    ...e,
    impostos: e.impostos ?? q.impostos, taxas: e.taxas ?? q.taxas, freteSaida: e.freteSaida ?? q.freteSaida,
    df: e.df ?? q.df, margem: e.margem ?? q.margem,
  };
}

export function somaDv(e: Entradas): number {
  return ou0(e.impostos) + ou0(e.comissao) + ou0(e.taxas) + ou0(e.freteSaida);
}

/** O preço de venda que deixa a margem pedida, e tudo o que a tela mostra dele. */
export function calcular(e: Entradas): Calculo {
  const custoBruto = ou0(e.custo) + ou0(e.frete);
  const dv = somaDv(e), df = ou0(e.df), margem = ou0(e.margem);
  const soma = dv + df + margem;
  const base = { custoBruto, dv, df, margem, soma, preco: null, lucro: null, multiplicador: null, divisor: null, markupSobreCusto: null, partes: null };
  if (e.custo === null || custoBruto <= 0) return { ...base, ok: false, motivo: "sem_custo" };
  if (soma >= CEM) return { ...base, ok: false, motivo: "soma_100" };
  const resto = BigInt(CEM - soma);
  const preco = dividir(BigInt(custoBruto) * BigInt(CEM), resto);
  if (preco > BigInt(MAX_CENTAVOS)) return { ...base, ok: false, motivo: "preco_alto" };
  const p = Number(preco);
  const dvR = Number(dividir(preco * BigInt(dv), BigInt(CEM)));
  const dfR = Number(dividir(preco * BigInt(df), BigInt(CEM)));
  const lucro = p - custoBruto - dvR - dfR;
  return {
    ...base, ok: true, motivo: null, preco: p, lucro,
    multiplicador: Number(dividir(BigInt(CEM) * 10_000n, resto)),
    divisor: CEM - soma,
    markupSobreCusto: Number(dividir(BigInt(p - custoBruto) * BigInt(CEM), BigInt(custoBruto))),
    partes: {
      custo: { centavos: custoBruto, pontos: CEM - soma },
      dv: { centavos: dvR, pontos: dv },
      df: { centavos: dfR, pontos: df },
      lucro: { centavos: lucro, pontos: margem },
    },
  };
}

function lucroEm(preco: number, custoBruto: number, dv: number, df: number): number {
  const p = BigInt(preco);
  return preco - custoBruto - Number(dividir(p * BigInt(dv), BigInt(CEM))) - Number(dividir(p * BigInt(df), BigInt(CEM)));
}

/** O caminho de volta: a um preço praticado, quanto sobra (ou falta) e qual a margem real. */
export function simular(e: Entradas, precoPraticado: number, calc: Calculo = calcular(e)): Simulacao {
  const custoBruto = ou0(e.custo) + ou0(e.frete);
  const dv = somaDv(e), df = ou0(e.df);
  const P = Math.max(0, Math.round(precoPraticado));
  const dvR = Number(dividir(BigInt(P) * BigInt(dv), BigInt(CEM)));
  const dfR = Number(dividir(BigInt(P) * BigInt(df), BigInt(CEM)));
  const lucro = P - custoBruto - dvR - dfR;
  const margem = P > 0 ? Number(dividir(BigInt(lucro) * BigInt(CEM), BigInt(P))) : null;
  let equilibrio: number | null = null;
  if (custoBruto <= 0) equilibrio = 0;
  else if (dv + df < CEM) {
    // O ponto exato (lucro zero), e o ajuste fino pelo arredondamento de cada parte.
    let q = Number((BigInt(custoBruto) * BigInt(CEM) + BigInt(CEM - dv - df) - 1n) / BigInt(CEM - dv - df));
    for (let i = 0; i < 6 && lucroEm(q, custoBruto, dv, df) < 0; i++) q++;
    for (let i = 0; i < 6 && q > 0 && lucroEm(q - 1, custoBruto, dv, df) >= 0; i++) q--;
    equilibrio = q;
  }
  return {
    preco: P, dv: dvR, df: dfR, lucro, margem, prejuizo: lucro < 0, equilibrio,
    diferenca: calc.ok && calc.preco !== null ? P - calc.preco : null,
    abaixoDoAlvo: margem !== null && margem < calc.margem,
  };
}

/** Como o produto está: sem custo, conta impossível, sem preço, no prejuízo, abaixo da margem ou na margem. */
export function statusDoProduto(e: Entradas, precoAtual: number | null): { status: Status; calculo: Calculo; simulacao: Simulacao | null } {
  const calculo = calcular(e);
  if (calculo.motivo === "sem_custo") return { status: "sem_custo", calculo, simulacao: null };
  const simulacao = precoAtual && precoAtual > 0 ? simular(e, precoAtual, calculo) : null;
  if (calculo.motivo === "soma_100" || calculo.motivo === "preco_alto") return { status: "impossivel", calculo, simulacao };
  if (!simulacao) return { status: "sem_preco", calculo, simulacao };
  if (simulacao.prejuizo) return { status: "prejuizo", calculo, simulacao };
  if (simulacao.abaixoDoAlvo) return { status: "abaixo", calculo, simulacao };
  return { status: "ok", calculo, simulacao };
}

// ── Escrever ────────────────────────────────────────────────────────────────
const milhar = (s: string) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ".");

/** Centavos → "R$ 1.234,56" (negativo: "-R$ 7,50"), sem passar por ponto flutuante. */
export function reais(centavos: number): string {
  const neg = centavos < 0, c = Math.abs(Math.round(centavos));
  const s = String(c).padStart(3, "0");
  return `${neg ? "-" : ""}R$ ${milhar(s.slice(0, -2))},${s.slice(-2)}`;
}

/** Pontos-base → "12,5%" (até 2 casas, sem zeros à toa). */
export function porcento(pontos: number): string {
  const neg = pontos < 0, p = Math.abs(Math.round(pontos));
  const inteiro = Math.floor(p / 100), resto = p % 100;
  const fr = resto ? `,${String(resto).padStart(2, "0").replace(/0$/, "")}` : "";
  return `${neg ? "-" : ""}${milhar(String(inteiro))}${fr}%`;
}

/** × 10⁴ → "1,7699". */
export function quatroCasas(n: number): string {
  const s = String(Math.round(n)).padStart(5, "0");
  return `${milhar(s.slice(0, -4))},${s.slice(-4)}`;
}

/** Centavos → "1234.56", o texto que vai para o banco (numeric). */
export function decimalDoBanco(centavosOuPontos: number | null): string | null {
  if (centavosOuPontos === null) return null;
  const neg = centavosOuPontos < 0, c = Math.abs(centavosOuPontos);
  const s = String(c).padStart(3, "0");
  return `${neg ? "-" : ""}${s.slice(0, -2)}.${s.slice(-2)}`;
}

// ── O padrão da empresa (settings.precificacao_padrao, em pontos-base) ──────
export function lerPadrao(v: unknown): Padrao {
  const o = (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
  const um = (x: unknown) => (typeof x === "number" && Number.isInteger(x) && x >= 0 && x <= CEM ? x : null);
  return {
    impostos: um(o.impostos), taxas: um(o.taxas), freteSaida: um(o.freteSaida), df: um(o.df), margem: um(o.margem),
    regime: ehRegime(o.regime) ? o.regime : null, detalhe: lerImpostosGuardados(o.detalhe),
    taxasDetalhe: lerTaxasGuardadas(o.taxasDetalhe), forma: ehForma(o.forma) ? o.forma : null, categorias: lerCategoriasGuardadas(o.categorias),
  };
}

export const NOME_DO_CAMPO: Readonly<Record<keyof Entradas, string>> = {
  custo: "Custo de aquisição", frete: "Frete de entrada", impostos: "Impostos sobre a venda", comissao: "Comissão",
  taxas: "Taxas de recebimento", freteSaida: "Frete de saída", df: "Despesas fixas (DF)", margem: "Margem de lucro (ML)",
};

/** O motivo de não dar para salvar estas entradas (já com o padrão da empresa), ou null. */
export function problemaDasEntradas(e: Entradas, efetivas: Entradas = e): string | null {
  for (const k of Object.keys(NOME_DO_CAMPO) as (keyof Entradas)[]) {
    const v = e[k];
    if (v !== null && (typeof v !== "number" || Number.isNaN(v))) {
      return k === "custo" || k === "frete"
        ? `${NOME_DO_CAMPO[k]}: informe um valor em reais (até R$ 9.999.999.999.999,99).`
        : `${NOME_DO_CAMPO[k]}: informe um percentual de 0% a 100%.`;
    }
  }
  const soma = somaDv(efetivas) + ou0(efetivas.df) + ou0(efetivas.margem);
  if (soma >= CEM) {
    return `Despesas variáveis, despesas fixas e margem somam ${porcento(soma)}: nenhum preço cobre isso. Reduza a margem ou as despesas para ficar abaixo de 100%.`;
  }
  return null;
}

// ── Os impostos sobre a venda, um por um ─────────────────────────────────────
// Cada imposto tem o seu campo, para ninguém somar de cabeça (e errar) o total.
// O regime tributário da empresa (nos padrões) decide quais campos aparecem: no
// Simples, o DAS já traz IRPJ, CSLL, PIS, Cofins, CPP e o ICMS ou o ISS; no
// Presumido e no Real, cada um vem separado (no Real, IRPJ e CSLL saem do lucro,
// não da venda). A soma é o "impostos" das despesas variáveis. O que vem de
// antes dos campos separados (um total só) aparece como "Outros impostos".
export type Regime = "simples" | "presumido" | "real" | "mei";
export const REGIMES: Readonly<Record<Regime, string>> = { simples: "Simples Nacional", presumido: "Lucro Presumido", real: "Lucro Real", mei: "MEI" };
export const ehRegime = (v: unknown): v is Regime => typeof v === "string" && Object.prototype.hasOwnProperty.call(REGIMES, v);
export type ChaveImposto = "das" | "icms" | "icms_st" | "iss" | "ipi" | "pis" | "cofins" | "irpj" | "csll" | "cbs" | "ibs" | "outros";
export const IMPOSTOS: readonly { chave: ChaveImposto; nome: string; regimes: readonly Regime[] }[] = [
  { chave: "das", nome: "Simples Nacional (DAS)", regimes: ["simples"] },
  { chave: "icms", nome: "ICMS", regimes: ["presumido", "real"] },
  { chave: "icms_st", nome: "ICMS-ST / DIFAL", regimes: ["simples", "presumido", "real"] },
  { chave: "iss", nome: "ISS", regimes: ["presumido", "real"] },
  { chave: "ipi", nome: "IPI", regimes: ["presumido", "real"] },
  { chave: "pis", nome: "PIS", regimes: ["presumido", "real"] },
  { chave: "cofins", nome: "Cofins", regimes: ["presumido", "real"] },
  { chave: "irpj", nome: "IRPJ", regimes: ["presumido"] },
  { chave: "csll", nome: "CSLL", regimes: ["presumido"] },
  { chave: "cbs", nome: "CBS", regimes: ["presumido", "real"] },
  { chave: "ibs", nome: "IBS", regimes: ["presumido", "real"] },
  { chave: "outros", nome: "Outros impostos sobre a venda", regimes: ["simples", "presumido", "real", "mei"] },
];
export const ehChaveImposto = (k: string): k is ChaveImposto => IMPOSTOS.some((i) => i.chave === k);
export const nomeDoImposto = (k: ChaveImposto): string => IMPOSTOS.find((i) => i.chave === k)!.nome;
/** Cada imposto em pontos-base; só os preenchidos. */
export type Impostos = Partial<Record<ChaveImposto, number>>;

/** Os campos de um regime, na ordem da tela (sem regime escolhido: todos). */
export function impostosDoRegime(regime: Regime | null): ChaveImposto[] {
  return IMPOSTOS.filter((i) => regime === null || i.regimes.includes(regime)).map((i) => i.chave);
}

/** O detalhe guardado no banco (pontos-base inteiros de 0 a 100%), só com chaves conhecidas; vazio → null. */
export function lerImpostosGuardados(v: unknown): Impostos | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out: Impostos = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (ehChaveImposto(k) && typeof x === "number" && Number.isInteger(x) && x >= 0 && x <= CEM) out[k] = x;
  }
  return Object.keys(out).length ? out : null;
}

/** O detalhe, ou o total de antes dos campos separados como "Outros impostos". */
export function detalheOuTotal(detalhe: Impostos | null, totalAntigo: number | null): Impostos | null {
  if (detalhe) return detalhe;
  return totalAntigo === null || Number.isNaN(totalAntigo) ? null : { outros: totalAntigo };
}

/**
 * Os impostos que chegaram ({ icms: "18", pis: "0,65", iss: "" }), juntos com o
 * que já havia: "" ou null limpa aquele imposto. null no lugar do objeto limpa tudo.
 */
export function lerImpostosDoPedido(v: unknown, atual: Impostos | null): { ok: true; valor: Impostos | null } | { ok: false; erro: string } {
  if (v === null) return { ok: true, valor: null };
  if (typeof v !== "object" || Array.isArray(v)) return { ok: false, erro: 'Impostos: mande um campo por imposto (ex.: { "icms": "18" }).' };
  const out: Impostos = { ...(atual ?? {}) };
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (!ehChaveImposto(k)) return { ok: false, erro: `Imposto desconhecido: "${k}".` };
    if (x === undefined) continue;
    const p = x === null || x === "" ? null : lerPontos(x);
    if (p === null) { delete out[k]; continue; }
    if (Number.isNaN(p)) return { ok: false, erro: `${nomeDoImposto(k)}: informe um percentual de 0% a 100%.` };
    out[k] = p;
  }
  return { ok: true, valor: Object.keys(out).length ? out : null };
}

export type OrigemDoImposto = "produto" | "categoria" | "padrao" | null;

/**
 * O que entra na conta: a soma dos impostos do regime, cada um do produto; se
 * vazio, da categoria do produto; se vazio, do padrão da empresa.
 */
export function impostosEfetivos(produto: Impostos | null, padrao: Impostos | null, regime: Regime | null, categoria: Impostos | null = null):
  { total: number | null; linhas: { chave: ChaveImposto; pontos: number | null; doPadrao: boolean; origem: OrigemDoImposto }[] } {
  let total: number | null = null;
  const linhas = impostosDoRegime(regime).map((chave) => {
    const proprio = produto?.[chave], daCategoria = categoria?.[chave], herdado = padrao?.[chave];
    const origem: OrigemDoImposto = proprio !== undefined ? "produto" : daCategoria !== undefined ? "categoria" : herdado !== undefined ? "padrao" : null;
    const pontos = origem === "produto" ? proprio! : origem === "categoria" ? daCategoria! : origem === "padrao" ? herdado! : null;
    if (pontos !== null) total = (total ?? 0) + pontos;
    return { chave, pontos, doPadrao: origem === "padrao", origem };
  });
  return { total, linhas };
}

/** A soma do próprio detalhe (o que fica em dv_impostos). */
export function somaDoDetalhe(d: Impostos | null): number | null {
  if (!d) return null;
  return Object.values(d).reduce((a, b) => a + (b ?? 0), 0);
}

/** "ICMS 18% · PIS 0,65%" (a auditoria). */
export function textoDosImpostos(d: Impostos | null): string {
  if (!d) return "—";
  return IMPOSTOS.filter((i) => d[i.chave] !== undefined).map((i) => `${i.nome} ${porcento(d[i.chave]!)}`).join(" · ") || "—";
}

/** O detalhe em % para a resposta da API ({ icms: 18, pis: 0.65 }). */
export function impostosEmPct(d: Impostos | null): Record<string, number> | null {
  if (!d) return null;
  const out: Record<string, number> = {};
  for (const i of IMPOSTOS) if (d[i.chave] !== undefined) out[i.chave] = d[i.chave]! / 100;
  return out;
}

// ── As categorias de produto e os impostos de cada uma ──────────────────────
// A pessoa preenche os impostos de uma categoria uma vez ("Eletrônicos": ICMS
// 18%, PIS 0,65%…) e todo produto daquela categoria já nasce com eles. A
// categoria é achada pelo nome sem acento, sem maiúscula e sem espaço sobrando:
// "Eletrônicos", "eletronicos " e "ELETRÔNICOS" são a mesma.
export type Categorias = Record<string, { nome: string; impostos: Impostos }>;
export const MAX_CATEGORIAS = 300;
export const MAX_NOME_CATEGORIA = 60;

export function chaveDaCategoria(nome: unknown): string | null {
  const s = String(nome ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  return s ? s.slice(0, MAX_NOME_CATEGORIA) : null;
}

export function lerCategoriasGuardadas(v: unknown): Categorias | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out: Categorias = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (!x || typeof x !== "object") continue;
    const nome = String((x as { nome?: unknown }).nome ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_NOME_CATEGORIA);
    const impostos = lerImpostosGuardados((x as { impostos?: unknown }).impostos);
    const chave = chaveDaCategoria(nome);
    if (!nome || !impostos || chave !== k) continue;
    out[k] = { nome, impostos };
  }
  return Object.keys(out).length ? out : null;
}

/** Os impostos da categoria deste produto (pelo nome), ou null. */
export function impostosDaCategoria(categorias: Categorias | null, nomeDaCategoria: unknown): Impostos | null {
  const k = chaveDaCategoria(nomeDaCategoria);
  return k && categorias?.[k] ? categorias[k]!.impostos : null;
}

// ── As taxas da adquirente (a maquininha), uma por forma de pagamento ───────
// Crédito, débito e PIX cobram diferente; o preço sugerido usa a forma que a
// pessoa escolhe (do produto ou, se vazia, a do padrão; sem nenhuma, crédito —
// a mais cara, a que cobre as outras). A taxa única de antes vira a do crédito.
export type FormaPagamento = "credito" | "debito" | "pix";
export const FORMAS: readonly { chave: FormaPagamento; nome: string }[] = [
  { chave: "credito", nome: "Crédito" }, { chave: "debito", nome: "Débito" }, { chave: "pix", nome: "PIX" },
];
export const ehForma = (v: unknown): v is FormaPagamento => v === "credito" || v === "debito" || v === "pix";
export const nomeDaForma = (f: FormaPagamento): string => FORMAS.find((x) => x.chave === f)!.nome;
/** Cada taxa em pontos-base; só as preenchidas. */
export type Taxas = Partial<Record<FormaPagamento, number>>;

export function lerTaxasGuardadas(v: unknown): Taxas | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out: Taxas = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (ehForma(k) && typeof x === "number" && Number.isInteger(x) && x >= 0 && x <= CEM) out[k] = x;
  }
  return Object.keys(out).length ? out : null;
}

/** O detalhe, ou a taxa única de antes como a do crédito. */
export function taxasOuTotal(detalhe: Taxas | null, totalAntigo: number | null): Taxas | null {
  if (detalhe) return detalhe;
  return totalAntigo === null || Number.isNaN(totalAntigo) ? null : { credito: totalAntigo };
}

/** As taxas que chegaram ({ credito: "3,99", pix: "" }), juntas com as que havia: "" ou null limpa. */
export function lerTaxasDoPedido(v: unknown, atual: Taxas | null): { ok: true; valor: Taxas | null } | { ok: false; erro: string } {
  if (v === null) return { ok: true, valor: null };
  if (typeof v !== "object" || Array.isArray(v)) return { ok: false, erro: 'Taxas: mande uma por forma de pagamento (ex.: { "credito": "3,99" }).' };
  const out: Taxas = { ...(atual ?? {}) };
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (!ehForma(k)) return { ok: false, erro: `Forma de pagamento desconhecida: "${k}" (use credito, debito ou pix).` };
    if (x === undefined) continue;
    const p = x === null || x === "" ? null : lerPontos(x);
    if (p === null) { delete out[k]; continue; }
    if (Number.isNaN(p)) return { ok: false, erro: `Taxa do ${nomeDaForma(k)}: informe um percentual de 0% a 100%.` };
    out[k] = p;
  }
  return { ok: true, valor: Object.keys(out).length ? out : null };
}

export const formaEfetiva = (doProduto: FormaPagamento | null | undefined, doPadrao: FormaPagamento | null | undefined): FormaPagamento =>
  doProduto ?? doPadrao ?? "credito";

/** A taxa que entra na conta: a da forma, do produto ou, se vazia, do padrão. */
export function taxaEfetiva(produto: Taxas | null, padrao: Taxas | null, forma: FormaPagamento): { pontos: number | null; doPadrao: boolean } {
  const p = produto?.[forma];
  if (p !== undefined) return { pontos: p, doPadrao: false };
  const h = padrao?.[forma];
  return h !== undefined ? { pontos: h, doPadrao: true } : { pontos: null, doPadrao: false };
}

export function taxasEmPct(d: Taxas | null): Record<string, number> | null {
  if (!d) return null;
  const out: Record<string, number> = {};
  for (const f of FORMAS) if (d[f.chave] !== undefined) out[f.chave] = d[f.chave]! / 100;
  return out;
}

/** "Crédito 3,99% · PIX 0,99%" (a auditoria). */
export function textoDasTaxas(d: Taxas | null): string {
  if (!d) return "—";
  return FORMAS.filter((f) => d[f.chave] !== undefined).map((f) => `${f.nome} ${porcento(d[f.chave]!)}`).join(" · ") || "—";
}
