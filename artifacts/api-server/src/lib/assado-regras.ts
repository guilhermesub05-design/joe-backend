// ─────────────────────────────────────────────────────────────────────
// A ficha do assado (melhorias-116) — as regras, puras (sem banco).
//
// Assados, defumados e preparos de carne não se medem pela receita que "rende X kg": parte-se da carne BRUTA, que
// perde peso duas vezes — na limpeza (o toalete) e no fogo (a cocção). Os temperos entram em PORCENTAGEM do peso
// limpo (o padrão dos açougueiros: 2% de sal servem para 10 kg ou para 35 kg), o carvão ou a lenha pela carne que vai
// ao fogo (ou a fornada inteira rateada), a embalagem por porção pronta e o resto em quantidade fixa por lote.
//
//   peso limpo     = bruto × (1 − quebra da limpeza)
//   peso pronto    = limpo × (1 − quebra no fogo)
//   rendimento     = pronto ÷ bruto              fator de correção (FC) = bruto ÷ pronto
//   tempero (g)    = limpo × % do tempero
//   sal puro (g)   = sal total alvo − o sal que os temperos já trazem (peso do tempero × % de sal nele)
//   carvão (kg)    = bruto × kg de carvão por kg bruto       fornada = custo da fornada × (bruto ÷ kg na fornada)
//   embalagens     = ⌈pronto ÷ porção⌉ × quantidade por porção
//   custo real/kg  = (carne + temperos + fogo + embalagem e fixos) ÷ peso pronto
//
// Dinheiro em centavos; pesos em gramas; percentuais em pontos-base (2,0% = 200); as quantidades dos insumos em
// milésimos da unidade (como em lib/peso-regras.ts) — tudo inteiro, as divisões arredondando o meio para longe do zero.
// ─────────────────────────────────────────────────────────────────────
import { lerCentavos, lerDecimal, CEM, MAX_CENTAVOS } from "./precificacao-regras.ts";

export type UnidadeA = "g" | "kg" | "ml" | "l" | "un" | "m" | "cm";
export const UNIDADES_A: Readonly<Record<UnidadeA, { nome: string; base: "g" | "ml" | "un" | "cm"; fator: number }>> = {
  g: { nome: "g", base: "g", fator: 1 }, kg: { nome: "kg", base: "g", fator: 1000 },
  ml: { nome: "ml", base: "ml", fator: 1 }, l: { nome: "L", base: "ml", fator: 1000 },
  un: { nome: "un", base: "un", fator: 1 }, m: { nome: "m", base: "cm", fator: 100 }, cm: { nome: "cm", base: "cm", fator: 1 },
};
const ehUnidade = (v: unknown): v is UnidadeA => typeof v === "string" && Object.prototype.hasOwnProperty.call(UNIDADES_A, v);

/** Como o insumo entra: % do peso limpo, carvão/lenha por kg bruto, a fornada rateada, por porção pronta ou fixo por lote. */
export type Modo = "pct" | "kg_bruto" | "fornada" | "porcao" | "fixo";
export const MODOS: Readonly<Record<Modo, string>> = {
  pct: "% do peso limpo", kg_bruto: "Carvão/lenha por kg bruto", fornada: "Fornada inteira (rateio)", porcao: "Por porção pronta", fixo: "Fixo por lote",
};
const ehModo = (v: unknown): v is Modo => typeof v === "string" && Object.prototype.hasOwnProperty.call(MODOS, v);

export type InsumoAssado = {
  nome: string; modo: Modo;
  /** pct: pontos-base; kg_bruto: gramas de combustível por kg bruto; fornada: gramas de carne na fornada; porcao e fixo: milésimos da unidade. */
  valor: number;
  unidade: UnidadeA;
  /** A compra (centavos; milésimos da unidade da compra). Na fornada, `preco` é o custo da fornada inteira. null = ainda sem preço. */
  preco: number | null; qtdCompra: number | null; unidadeCompra: UnidadeA | null;
  /** Só no pct: quanto de sal o tempero tem (pontos-base) e se é o sal puro (o % dele é o SAL TOTAL alvo). */
  sal: number; salPuro: boolean;
};
export type Assado = {
  corte: string | null; carne: string;
  bruto: number; precoKg: number | null; limpeza: number; coccao: number;
  /** A porção pronta em gramas (para os insumos "por porção"); 0 = sem porção. */
  porcao: number;
  insumos: InsumoAssado[];
};

// ── O padrão técnico de cada corte (as faixas usuais: mínimo, máximo e a média que entra na ficha) ──
export type Faixa = readonly [number, number, number];
export type Corte = { nome: string; doCorte: string; limpeza: Faixa; coccao: Faixa; sal: Faixa; rub: Faixa; liquido: Faixa; liquidoNome: string; dica: string };
export const CORTES: Readonly<Record<string, Corte>> = {
  cupim: {
    nome: "Cupim bovino (Pit Smoker ou brasa, com embrulho)", doCorte: "do cupim", limpeza: [400, 800, 600], coccao: [2800, 3500, 3200], sal: [180, 220, 200], rub: [120, 180, 150],
    liquido: [250, 450, 350], liquidoNome: "Binder + manteiga ou caldo do embrulho",
    dica: "Embrulhado no butcher paper ou no alumínio depois da casca, a quebra fica perto do mínimo; aberto o tempo todo na brasa alta, perto do máximo.",
  },
  costelao: {
    nome: "Costelão bovino com osso (brasa, fogo de chão ou smoker)", doCorte: "do costelão", limpeza: [600, 1200, 800], coccao: [3000, 3800, 3400], sal: [150, 190, 170], rub: [80, 150, 120],
    liquido: [150, 300, 200], liquidoNome: "Binder leve + spritz",
    dica: "O osso pesa na balança mas não absorve sal: por isso o sal fica abaixo do cupim. Vendido desossado depois de assar, o rendimento cai para perto de 40% a 46%.",
  },
  costelinha: {
    nome: "Costelinha suína BBQ com osso (Pit Smoker ou indireto)", doCorte: "da costelinha", limpeza: [500, 1200, 800], coccao: [2400, 3000, 2700], sal: [130, 170, 150], rub: [180, 250, 220],
    liquido: [700, 1100, 900], liquidoNome: "Mostarda + molho BBQ (glaze)",
    dica: "O molho BBQ já traz sódio e açúcar: o sal puro fica entre 1,3% e 1,5% para a carne não sair salgada.",
  },
  frango: {
    nome: "Frango assado inteiro (máquina rotativa ou defumador)", doCorte: "do frango", limpeza: [200, 500, 300], coccao: [2200, 2800, 2500], sal: [160, 200, 180], rub: [60, 120, 80],
    liquido: [1000, 1500, 1200], liquidoNome: "Marinada ou salmoura",
    dica: "Dissolver o sal na marinada e descansar de 12 h a 24 h na geladeira segura a quebra perto de 25% e padroniza o peso por unidade.",
  },
};
/** A faixa usual do sal total quando a ficha não tem corte: de 1,2% a 2,5% do peso limpo. */
export const SAL_SEM_CORTE: readonly [number, number] = [120, 250];
export const MAX_INSUMOS_A = 40;
const MAX_GRAMAS_A = 1_000_000;

const div = (a: bigint, b: bigint): bigint => {
  const neg = (a < 0n) !== (b < 0n);
  const x = a < 0n ? -a : a, y = b < 0n ? -b : b;
  const q = (2n * x + y) / (2n * y);
  return neg ? -q : q;
};
const d = (a: number | bigint, b: number | bigint): number => Number(div(BigInt(a), BigInt(b)));
const texto = (v: unknown, max: number) => String(v ?? "").trim().replace(/\s+/g, " ").slice(0, max);

/** Uma quantidade digitada em milésimos ("0,45" → 450; "40" → 40000); a vírgula é sempre o decimal. null = inválida. */
export function lerMilesimos(v: unknown): number | null {
  const s = typeof v === "number" ? (Number.isFinite(v) && v > 0 ? v.toFixed(6) : "") : String(v ?? "").trim().replace(/\s+/g, "").replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const [i, f = ""] = s.split(".");
  const fr = (f + "0000").slice(0, 4);
  let n = Number(i) * 1000 + Number(fr.slice(0, 3));
  if (Number(fr[3]) >= 5) n += 1;
  return Number.isSafeInteger(n) && n > 0 && n <= 1_000_000_000_000 ? n : null;
}
const pontos = (v: unknown): number | null => {
  if (v === undefined || v === null || v === "") return null;
  const p = lerDecimal(v, 2);
  return p === null || Number.isNaN(p) ? null : p;
};

/**
 * A ficha do assado que chega da tela (kg, % e R$ como a pessoa digita). `tolerante` (a prévia, enquanto ela digita):
 * o preço que falta conta R$ 0,00 e vira um aviso, em vez de erro.
 */
export function lerAssado(v: unknown, tolerante = false): { ok: true; assado: Assado } | { ok: false; erro: string } {
  const o = (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
  const corte = typeof o.corte === "string" && CORTES[o.corte] ? o.corte : null;
  const carne = texto(o.carne, 80) || (corte ? CORTES[corte]!.nome.split(" (")[0]! : "Carne");
  const bruto = lerMilesimos(o.bruto_kg);
  if (bruto === null || bruto > MAX_GRAMAS_A) return { ok: false, erro: "Informe o peso bruto da carne do lote, em kg (ex.: 10)." };
  let precoKg: number | null = o.preco_kg === undefined || o.preco_kg === null || o.preco_kg === "" ? null : lerCentavos(o.preco_kg);
  if (precoKg !== null && (Number.isNaN(precoKg) || precoKg < 0 || precoKg > MAX_CENTAVOS)) return { ok: false, erro: "O preço da carne vai em reais por kg (ex.: 28,00)." };
  if (precoKg === null && !tolerante) return { ok: false, erro: "Informe o preço da carne, em reais por kg." };
  const vazio = (x: unknown) => x === undefined || x === null || x === "";
  const limpeza = vazio(o.limpeza_pct) ? 0 : pontos(o.limpeza_pct), coccao = vazio(o.coccao_pct) ? 0 : pontos(o.coccao_pct);
  if (limpeza === null || limpeza < 0 || limpeza >= CEM) return { ok: false, erro: "A quebra na limpeza vai de 0% a 99,99%." };
  if (coccao === null || coccao < 0 || coccao >= CEM) return { ok: false, erro: "A quebra no fogo vai de 0% a 99,99%." };
  let porcao = 0;
  if (o.porcao_g !== undefined && o.porcao_g !== null && o.porcao_g !== "") {
    const q = lerMilesimos(o.porcao_g);
    porcao = q === null ? NaN : q / 1000;
    if (!Number.isInteger(porcao) || porcao <= 0 || porcao > MAX_GRAMAS_A) return { ok: false, erro: "A porção pronta vai em gramas inteiros (ex.: 500)." };
  }
  const lista = Array.isArray(o.insumos) ? o.insumos : [];
  if (lista.length > MAX_INSUMOS_A) return { ok: false, erro: `No máximo ${MAX_INSUMOS_A} insumos por ficha.` };
  const insumos: InsumoAssado[] = [];
  for (const [n, x] of lista.entries()) {
    const i = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    const nome = texto(i.nome, 80);
    if (!nome && !i.valor && !i.preco) continue; // linha vazia: some
    const linha = nome || `o insumo ${n + 1}`;
    if (!nome) return { ok: false, erro: `Dê um nome ao insumo ${n + 1}.` };
    const modo: Modo = ehModo(i.modo) ? i.modo : "pct";
    let valor: number | null, unidade: UnidadeA = "g";
    if (modo === "pct") {
      valor = pontos(i.valor);
      if (valor === null || valor <= 0 || valor > 5000) return { ok: false, erro: `${nome}: a porcentagem sobre o peso limpo vai de 0,01% a 50% (ex.: 2,0).` };
    } else if (modo === "kg_bruto") {
      valor = lerMilesimos(i.valor); unidade = "kg";
      if (valor === null || valor > 10_000) return { ok: false, erro: `${nome}: quantos kg de carvão ou lenha vão por kg de carne bruta (ex.: 0,45)?` };
    } else if (modo === "fornada") {
      valor = lerMilesimos(i.valor); unidade = "kg";
      if (valor === null || valor > MAX_GRAMAS_A) return { ok: false, erro: `${nome}: quantos kg de carne bruta vão juntos na fornada (ex.: 40)?` };
    } else {
      valor = lerMilesimos(i.valor);
      unidade = ehUnidade(i.unidade) ? i.unidade : "un";
      if (valor === null) return { ok: false, erro: `${nome}: informe a quantidade ${modo === "porcao" ? "por porção" : "por lote"}.` };
      if (modo === "porcao" && !porcao) return { ok: false, erro: `${nome} entra por porção pronta: informe o peso da porção (ex.: 500 g).` };
    }
    const preco = i.preco === undefined || i.preco === null || i.preco === "" ? null : lerCentavos(i.preco);
    if (preco !== null && (Number.isNaN(preco) || preco < 0 || preco > MAX_CENTAVOS)) return { ok: false, erro: `O preço de ${linha} vai em reais (ex.: 12,00).` };
    if (preco === null && !tolerante) return { ok: false, erro: modo === "fornada" ? `Informe quanto custa a fornada inteira de ${linha}.` : `Informe o preço pago em ${linha}.` };
    let qtdCompra: number | null = null, unidadeCompra: UnidadeA | null = null;
    if (modo !== "fornada") {
      qtdCompra = i.qtd_compra === undefined || i.qtd_compra === null || i.qtd_compra === "" ? null : lerMilesimos(i.qtd_compra);
      unidadeCompra = ehUnidade(i.unidade_compra) ? i.unidade_compra : null;
      if (qtdCompra === null && preco !== null) return { ok: false, erro: `Informe quanto veio na compra de ${linha} (ex.: 10 kg).` };
      if (!unidadeCompra) unidadeCompra = modo === "pct" || modo === "kg_bruto" ? "kg" : unidade;
      const base = UNIDADES_A[unidadeCompra].base;
      if ((modo === "pct" && base !== "g" && base !== "ml") || (modo === "kg_bruto" && base !== "g")) {
        return { ok: false, erro: `${nome}: ${modo === "pct" ? "a porcentagem é de peso; a compra vai em g, kg, ml ou L" : "o carvão ou a lenha vai em g ou kg"}.` };
      }
      if ((modo === "porcao" || modo === "fixo") && UNIDADES_A[unidade].base !== base) {
        return { ok: false, erro: `${nome}: usa ${UNIDADES_A[unidade].nome} e a compra está em ${UNIDADES_A[unidadeCompra].nome}. Use medidas do mesmo tipo.` };
      }
    }
    const sal = modo === "pct" && !vazio(i.sal_pct) ? pontos(i.sal_pct) : 0;
    if (sal === null || sal < 0 || sal > CEM) return { ok: false, erro: `${nome}: o sal na mistura vai de 0% a 100%.` };
    const salPuro = modo === "pct" && (i.sal_puro === true || i.sal_puro === "true");
    if (salPuro && insumos.some((x) => x.salPuro)) return { ok: false, erro: "Só um insumo pode ser o sal puro." };
    insumos.push({ nome, modo, valor, unidade, preco, qtdCompra, unidadeCompra, sal: salPuro ? CEM : sal, salPuro });
  }
  if (d(BigInt(d(BigInt(bruto) * BigInt(CEM - limpeza), CEM)) * BigInt(CEM - coccao), CEM) <= 0) return { ok: false, erro: "Com essas quebras não sobra carne pronta: confira as porcentagens." };
  return { ok: true, assado: { corte, carne, bruto, precoKg, limpeza, coccao, porcao, insumos } };
}

/** A ficha guardada no banco, lida com desconfiança (o mesmo formato interno); inválida = null. */
export function assadoGuardado(v: unknown): Assado | null {
  if (!v || typeof v !== "object") return null;
  const a = v as Assado;
  const int = (n: unknown, min = 0) => Number.isSafeInteger(n) && (n as number) >= min;
  if (!int(a.bruto, 1) || !int(a.limpeza) || a.limpeza >= CEM || !int(a.coccao) || a.coccao >= CEM || !int(a.porcao) || typeof a.carne !== "string") return null;
  if (a.precoKg !== null && !int(a.precoKg)) return null;
  const insumos = (Array.isArray(a.insumos) ? a.insumos : []).filter((i) => !!i && typeof i === "object" && typeof i.nome === "string" && ehModo(i.modo)
    && int(i.valor, 1) && ehUnidade(i.unidade) && (i.preco === null || int(i.preco)) && (i.qtdCompra === null || int(i.qtdCompra, 1))
    && (i.unidadeCompra === null || ehUnidade(i.unidadeCompra)) && int(i.sal) && typeof i.salPuro === "boolean");
  return { corte: typeof a.corte === "string" && CORTES[a.corte] ? a.corte : null, carne: a.carne, bruto: a.bruto, precoKg: a.precoKg, limpeza: a.limpeza, coccao: a.coccao, porcao: a.porcao, insumos };
}

// ── A conta ────────────────────────────────────────────────────────────
export type Grupo = "carne" | "temperos" | "fogo" | "embalagem";
export const GRUPOS: Readonly<Record<Grupo, string>> = { carne: "Carne", temperos: "Temperos", fogo: "Carvão e lenha", embalagem: "Embalagem e fixos" };
const GRUPO_DO_MODO: Readonly<Record<Modo, Grupo>> = { pct: "temperos", kg_bruto: "fogo", fornada: "fogo", porcao: "embalagem", fixo: "embalagem" };

export type LinhaDaConta = {
  nome: string; modo: Modo; grupo: Grupo;
  /** Quanto separar, em milésimos da unidade base (mg ≈ ml×1000, milésimos de un, de cm); null na fornada. */
  qtd: number | null; base: "g" | "ml" | "un" | "cm"; custo: number; semPreco: boolean;
  /** O sal que este insumo põe no lote (mg). */
  salMg: number;
};
export type ContaDoAssado = {
  bruto: number; limpo: number; pronto: number; rendimento: number; fc: number | null; porcoes: number;
  carne: number; linhas: LinhaDaConta[]; custoLote: number; custoKgPronto: number | null; custoKgCru: number | null;
  grupos: { grupo: Grupo; custo: number; pontos: number }[];
  sal: { mg: number; pontos: number; faixa: readonly [number, number]; doCorte: boolean } | null;
  fogoPorKg: number | null; alertas: string[];
};
const pct = (p: number) => `${(p / 100).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 2 })}%`;
const brl = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
export const gramasDeMg = (mg: number) => `${(mg / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}`;

/** A conta do lote. `brutoDoLote` refaz a conta para outro peso (o "vou preparar 35 kg"); sem ele, o lote da ficha. */
export function contaDoAssado(a: Assado, brutoDoLote: number = a.bruto): ContaDoAssado {
  const bruto = brutoDoLote;
  const limpo = d(BigInt(bruto) * BigInt(CEM - a.limpeza), CEM);
  const pronto = d(BigInt(limpo) * BigInt(CEM - a.coccao), CEM);
  const porcoes = a.porcao > 0 && pronto > 0 ? Math.ceil(pronto / a.porcao) : 0;
  const carne = a.precoKg === null ? 0 : d(BigInt(a.precoKg) * BigInt(bruto), 1000);
  const custoDe = (i: InsumoAssado, qtdBase: number): number => i.preco === null || !i.qtdCompra || !i.unidadeCompra
    ? 0 : d(BigInt(i.preco) * BigInt(qtdBase), BigInt(i.qtdCompra) * BigInt(UNIDADES_A[i.unidadeCompra].fator));
  // Primeiro os temperos que não são o sal puro (o sal deles desconta do sal puro), depois o resto.
  const linhas: LinhaDaConta[] = new Array(a.insumos.length);
  let salDosTemperos = 0;
  a.insumos.forEach((i, n) => {
    if (i.modo !== "pct" || i.salPuro) return;
    const qtd = d(BigInt(limpo) * 1000n * BigInt(i.valor), CEM);
    const salMg = d(BigInt(qtd) * BigInt(i.sal), CEM);
    salDosTemperos += salMg;
    linhas[n] = { nome: i.nome, modo: i.modo, grupo: "temperos", qtd, base: i.unidadeCompra && UNIDADES_A[i.unidadeCompra].base === "ml" ? "ml" : "g", custo: custoDe(i, qtd), semPreco: i.preco === null, salMg };
  });
  const alertas: string[] = [];
  let alvoDoSal: number | null = null;
  a.insumos.forEach((i, n) => {
    if (linhas[n]) return;
    let qtd: number | null = null, custo = 0, salMg = 0, base: LinhaDaConta["base"] = "g";
    if (i.modo === "pct") { // o sal puro: completa o sal total alvo
      alvoDoSal = d(BigInt(limpo) * 1000n * BigInt(i.valor), CEM);
      qtd = Math.max(0, alvoDoSal - salDosTemperos);
      if (salDosTemperos > alvoDoSal) alertas.push(`Os temperos já trazem ${gramasDeMg(salDosTemperos)} g de sal, mais que o sal total de ${pct(i.valor)} (${gramasDeMg(alvoDoSal)} g): o sal puro ficou em zero.`);
      salMg = qtd; custo = custoDe(i, qtd);
    } else if (i.modo === "kg_bruto") {
      qtd = bruto * i.valor; // gramas × (g por kg) = mg
      custo = custoDe(i, qtd);
    } else if (i.modo === "fornada") {
      if (i.valor < bruto) alertas.push(`${i.nome}: a fornada tem menos carne (${(i.valor / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 3 })} kg) que o lote; contei a fornada inteira para este lote.`);
      custo = i.preco === null ? 0 : d(BigInt(i.preco) * BigInt(Math.min(bruto, i.valor)), BigInt(i.valor));
    } else {
      base = UNIDADES_A[i.unidade].base;
      qtd = (i.modo === "porcao" ? porcoes : 1) * i.valor * UNIDADES_A[i.unidade].fator;
      custo = custoDe(i, qtd);
    }
    linhas[n] = { nome: i.nome, modo: i.modo, grupo: GRUPO_DO_MODO[i.modo], qtd, base, custo, semPreco: i.preco === null, salMg };
  });
  const custoLote = carne + linhas.reduce((s, l) => s + l.custo, 0);
  const somaDo = (g: Grupo) => (g === "carne" ? carne : linhas.filter((l) => l.grupo === g).reduce((s, l) => s + l.custo, 0));
  const grupos = (Object.keys(GRUPOS) as Grupo[]).map((g) => ({ grupo: g, custo: somaDo(g), pontos: custoLote > 0 ? d(somaDo(g) * CEM, custoLote) : 0 }));
  // O sal total (o puro e o que vem nos temperos) contra a faixa do corte, ou a faixa geral.
  const salMg = linhas.reduce((s, l) => s + l.salMg, 0);
  const faixaDoCorte = a.corte ? CORTES[a.corte]!.sal : null;
  const faixa: readonly [number, number] = faixaDoCorte ? [faixaDoCorte[0], faixaDoCorte[1]] : SAL_SEM_CORTE;
  const sal = salMg > 0 || alvoDoSal !== null ? { mg: salMg, pontos: limpo > 0 ? d(BigInt(salMg) * BigInt(CEM), BigInt(limpo) * 1000n) : 0, faixa, doCorte: !!faixaDoCorte } : null;
  const faixaTexto = `da faixa usual${faixaDoCorte ? ` ${CORTES[a.corte!]!.doCorte}` : ""} (${pct(faixa[0])} a ${pct(faixa[1])})`;
  if (sal && sal.pontos > faixa[1]) alertas.push(`O sal total está em ${pct(sal.pontos)} do peso limpo, acima ${faixaTexto}: o lote pode sair salgado.`);
  else if (sal && sal.pontos < faixa[0]) alertas.push(`O sal total está em ${pct(sal.pontos)} do peso limpo, abaixo ${faixaTexto}: pode faltar realce de sabor.`);
  const fogo = somaDo("fogo");
  if (custoLote > 0 && fogo * CEM > custoLote * 1000) alertas.push(`O carvão e a lenha estão pesando ${pct(d(fogo * CEM, custoLote))} do custo: assar mais carne na mesma fornada baixa esse custo.`);
  if (a.precoKg === null) alertas.push("Falta o preço da carne por kg (contei R$ 0,00).");
  const semPreco = linhas.filter((l) => l.semPreco).map((l) => l.nome);
  if (semPreco.length) alertas.push(`Falta o preço de: ${semPreco.join(", ")} (contei R$ 0,00).`);
  return {
    bruto, limpo, pronto, rendimento: bruto > 0 ? d(pronto * CEM, bruto) : 0, fc: pronto > 0 ? d(bruto * 100, pronto) : null, porcoes,
    carne, linhas, custoLote, custoKgPronto: pronto > 0 ? d(BigInt(custoLote) * 1000n, pronto) : null, custoKgCru: a.precoKg,
    grupos, sal, fogoPorKg: bruto > 0 && fogo > 0 ? d(fogo * 1000, bruto) : null, alertas,
  };
}

/** "190 g", "1.164 ml", "4,5 kg", "14 un", "3 m" — o que separar na bancada. */
export function quantidadeLegivel(l: LinhaDaConta): string {
  if (l.qtd === null) return "—";
  if (l.modo === "kg_bruto") return `${(l.qtd / 1_000_000).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} kg`;
  const n = l.qtd / 1000;
  if (l.base === "un") return `${n.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} un`;
  if (l.base === "cm") return n >= 100 ? `${(n / 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} m` : `${n.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} cm`;
  return `${n.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} ${l.base}`;
}
export const custoLegivel = brl;
