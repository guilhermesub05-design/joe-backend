// ─────────────────────────────────────────────────────────────────────────────
// Precificação por peso (melhorias-52) — as regras, puras (sem banco).
//
// O produto vendido por kg (um bolo, uma torta, um queijo porcionado) tem uma
// FICHA TÉCNICA: os insumos da receita, quanto rende e quanto se perde. Dela sai
// o custo por kg, que entra na mesma conta da Precificação (DV, DF, margem →
// preço sugerido por kg). E cada PORÇÃO (250 g, 500 g, 1 kg…) leva a embalagem
// dela; o peso livre (o que o cliente pedir) também.
//
//   custo de cada insumo = preço pago × (quantidade usada ÷ quantidade comprada)
//   custo da receita     = Σ custo dos insumos
//   peso vendável        = rendimento × (1 − perda)
//   custo por kg         = custo da receita ÷ peso vendável (em kg)
//   custo da porção      = custo por kg × peso da porção + embalagem
//   preço da porção      = a conta da Precificação com o custo da porção
//
// Dinheiro em centavos; peso em gramas; quantidades dos insumos em milésimos
// (0,6 kg = 600 milésimos de kg) — tudo inteiro, as divisões arredondando o
// meio para longe do zero, como em lib/precificacao-regras.ts.
// ─────────────────────────────────────────────────────────────────────────────
import { calcular, lerDecimal, lerCentavos, CEM, MAX_CENTAVOS, type Calculo, type Entradas } from "./precificacao-regras.ts";
import { assadoGuardado, contaDoAssado, lerAssado, type Assado } from "./assado-regras.ts";

export type Unidade = "g" | "kg" | "ml" | "l" | "un";
export const UNIDADES: Readonly<Record<Unidade, { nome: string; base: "g" | "ml" | "un"; fator: number }>> = {
  g: { nome: "g", base: "g", fator: 1 },
  kg: { nome: "kg", base: "g", fator: 1000 },
  ml: { nome: "ml", base: "ml", fator: 1 },
  l: { nome: "L", base: "ml", fator: 1000 },
  un: { nome: "un", base: "un", fator: 1 },
};
const ehUnidade = (v: unknown): v is Unidade => typeof v === "string" && Object.prototype.hasOwnProperty.call(UNIDADES, v);

export const MAX_INSUMOS = 60;
export const MAX_PORCOES = 12;
export const MAX_GRAMAS = 1_000_000; // 1 tonelada: mais que isso é erro de digitação

/** Um insumo: quanto a receita usa e quanto custou na compra (milésimos da unidade; centavos). */
export type Insumo = { nome: string; qtd: number; unidade: Unidade; preco: number; qtdCompra: number; unidadeCompra: Unidade };
/** A ficha técnica: os insumos, o rendimento (gramas) e a perda (pontos-base). */
export type Ficha = { insumos: Insumo[]; rendimento: number; perda: number; /** melhorias-116: a ficha do assado (a carne e a dupla quebra). */ assado?: Assado | null };
/** A ficha tem conta (insumos da receita ou o assado)? */
export const temFicha = (f: Ficha): boolean => f.insumos.length > 0 || !!f.assado;
export type Porcao = { gramas: number; embalagem: number };

const div = (a: bigint, b: bigint): bigint => {
  const neg = (a < 0n) !== (b < 0n);
  const x = a < 0n ? -a : a, y = b < 0n ? -b : b;
  const q = (2n * x + y) / (2n * y);
  return neg ? -q : q;
};

/**
 * Uma quantidade digitada, em milésimos: "0,6" → 600, "2,500" → 2500 (2,5),
 * "1.500" → 1500000 (mil e quinhentos), 1.5 → 1500. Na quantidade, a vírgula é
 * SEMPRE o decimal (diferente do dinheiro, onde "2,500" seria milhar). null = inválida.
 */
export function lerQuantidade(v: unknown): number | null {
  let s: string;
  if (typeof v === "number") { if (!Number.isFinite(v) || v <= 0) return null; s = v.toFixed(6); }
  else if (typeof v === "string") s = v.trim().replace(/\s+/g, "");
  else return null;
  if (!s) return null;
  let inteiro: string, fracao: string;
  if (s.includes(",")) {
    const [a, b = "", ...resto] = s.split(",");
    if (resto.length) return null;
    inteiro = a!.replace(/\./g, ""); fracao = b;
  } else if ((s.match(/\./g) || []).length === 1 && typeof v !== "string") {
    [inteiro, fracao = ""] = s.split(".") as [string, string?] as [string, string];
  } else if ((s.match(/\./g) || []).length === 1 && !/^[1-9]\d{0,2}\.\d{3}$/.test(s)) {
    [inteiro, fracao = ""] = s.split(".") as [string, string?] as [string, string];
  } else {
    inteiro = s.replace(/\./g, ""); fracao = "";
  }
  if (!/^\d*$/.test(inteiro) || !/^\d*$/.test(fracao) || !(inteiro + fracao)) return null;
  const f = fracao.padEnd(4, "0");
  let n = Number(inteiro || "0") * 1000 + Number(f.slice(0, 3));
  if (Number(f[3]) >= 5) n += 1;
  return Number.isSafeInteger(n) && n > 0 && n <= 1_000_000_000_000 ? n : null;
}

/** O custo do insumo na receita (centavos). */
export function custoDoInsumo(i: Insumo): number {
  const usado = BigInt(i.qtd) * BigInt(UNIDADES[i.unidade].fator);
  const comprado = BigInt(i.qtdCompra) * BigInt(UNIDADES[i.unidadeCompra].fator);
  return Number(div(BigInt(i.preco) * usado, comprado));
}

export type ContaDaFicha = {
  custoReceita: number; pesoVendavel: number; custoKg: number | null;
  insumos: { nome: string; custo: number }[];
};
/** A conta da ficha: o custo da receita, o peso vendável (g) e o custo por kg (centavos; null sem peso). */
export function contaDaFicha(f: Ficha): ContaDaFicha {
  if (f.assado) {
    const c = contaDoAssado(f.assado);
    return { custoReceita: c.custoLote, pesoVendavel: c.pronto, custoKg: c.custoKgPronto, insumos: [{ nome: f.assado.carne, custo: c.carne }, ...c.linhas.map((l) => ({ nome: l.nome, custo: l.custo }))] };
  }
  const insumos = f.insumos.map((i) => ({ nome: i.nome, custo: custoDoInsumo(i) }));
  const custoReceita = insumos.reduce((s, i) => s + i.custo, 0);
  const pesoVendavel = Number(div(BigInt(f.rendimento) * BigInt(CEM - f.perda), BigInt(CEM)));
  const custoKg = pesoVendavel > 0 ? Number(div(BigInt(custoReceita) * 1000n, BigInt(pesoVendavel))) : null;
  return { custoReceita, pesoVendavel, custoKg, insumos };
}

/** O custo de um peso (g) a partir do custo por kg, mais a embalagem. */
export function custoDoPeso(custoKg: number, gramas: number, embalagem = 0): number {
  return Number(div(BigInt(custoKg) * BigInt(gramas), 1000n)) + embalagem;
}

/**
 * O preço de um peso: a conta da Precificação com o custo do peso. `ent` são as
 * entradas EFETIVAS do produto (com o padrão da empresa), com o custo e o frete
 * de entrada POR KG; o frete acompanha o peso.
 */
export function precoDoPeso(ent: Entradas, gramas: number, embalagem = 0): Calculo & { custoPeso: number } {
  const custoPeso = ent.custo === null ? 0 : custoDoPeso(ent.custo, gramas, embalagem);
  const frete = ent.frete === null ? null : custoDoPeso(ent.frete, gramas, 0);
  const c = calcular({ ...ent, custo: ent.custo === null ? null : custoPeso, frete });
  return { ...c, custoPeso };
}

const texto = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** A ficha que chega da tela (kg e % como a pessoa digita). Devolve a ficha ou o erro, em português. */
export function lerFicha(v: unknown, tolerante = false): { ok: true; ficha: Ficha } | { ok: false; erro: string } {
  const o = (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
  // O assado (melhorias-116): a carne bruta, a dupla quebra e os insumos por %. `tolerante` = a prévia, enquanto digita.
  if (o.modo === "assado") {
    const a = lerAssado(o.assado, tolerante);
    return a.ok ? { ok: true, ficha: { insumos: [], rendimento: 0, perda: 0, assado: a.assado } } : a;
  }
  const lista = Array.isArray(o.insumos) ? o.insumos : [];
  if (lista.length > MAX_INSUMOS) return { ok: false, erro: `No máximo ${MAX_INSUMOS} insumos por ficha.` };
  const insumos: Insumo[] = [];
  for (const [n, x] of lista.entries()) {
    const i = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    const nome = texto(i.nome, 80);
    const linha = nome || `o insumo ${n + 1}`;
    if (!nome && !i.qtd && !i.preco) continue; // linha vazia: some
    if (!nome) return { ok: false, erro: `Dê um nome ao insumo ${n + 1}.` };
    const qtd = lerQuantidade(i.qtd), qtdCompra = lerQuantidade(i.qtd_compra ?? i.qtdCompra ?? 1);
    const unidade = ehUnidade(i.unidade) ? i.unidade : null, unidadeCompra = ehUnidade(i.unidade_compra ?? i.unidadeCompra) ? (i.unidade_compra ?? i.unidadeCompra) as Unidade : unidade;
    const preco = lerCentavos(i.preco);
    if (qtd === null) return { ok: false, erro: `Informe quanto ${linha} usa na receita.` };
    if (!unidade || !unidadeCompra) return { ok: false, erro: `Escolha a medida de ${linha}: g, kg, ml, L ou un.` };
    if (UNIDADES[unidade].base !== UNIDADES[unidadeCompra].base) {
      return { ok: false, erro: `${nome}: a receita usa ${UNIDADES[unidade].nome} e a compra está em ${UNIDADES[unidadeCompra].nome}. Use medidas do mesmo tipo (peso com peso, volume com volume).` };
    }
    if (preco === null || Number.isNaN(preco) || preco < 0 || preco > MAX_CENTAVOS) return { ok: false, erro: `Informe o preço pago em ${linha}.` };
    if (qtdCompra === null) return { ok: false, erro: `Informe quanto veio na compra de ${linha}.` };
    insumos.push({ nome, qtd, unidade, preco, qtdCompra, unidadeCompra });
  }
  const rend = lerQuantidade(o.rendimento_kg ?? o.rendimentoKg);
  if (insumos.length && rend === null) return { ok: false, erro: "Informe quanto a receita rende, em kg (ex.: 1,8)." };
  const rendimento = rend === null ? 0 : rend; // milésimos de kg = gramas
  if (rendimento > MAX_GRAMAS) return { ok: false, erro: "Rendimento grande demais: confira o número (em kg)." };
  const p = o.perda_pct ?? o.perdaPct;
  const perda = p === undefined || p === null || p === "" ? 0 : lerDecimal(p, 2);
  if (perda === null || Number.isNaN(perda) || perda < 0 || perda >= CEM) return { ok: false, erro: "A perda no preparo vai de 0% a 99,99%." };
  return { ok: true, ficha: { insumos, rendimento, perda } };
}

/** As porções que chegam da tela: peso em g e embalagem em reais. */
export function lerPorcoes(v: unknown): { ok: true; porcoes: Porcao[] } | { ok: false; erro: string } {
  const lista = Array.isArray(v) ? v : [];
  if (lista.length > MAX_PORCOES) return { ok: false, erro: `No máximo ${MAX_PORCOES} porções por produto.` };
  const porcoes: Porcao[] = [];
  for (const [n, x] of lista.entries()) {
    const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    if ((o.gramas === undefined || o.gramas === "" || o.gramas === null) && !o.embalagem) continue;
    const q = lerQuantidade(o.gramas);
    const g = q === null ? NaN : q / 1000;
    if (!Number.isInteger(g) || g <= 0 || g > MAX_GRAMAS) return { ok: false, erro: `Porção ${n + 1}: o peso vai em gramas inteiros (ex.: 250).` };
    const e = o.embalagem === undefined || o.embalagem === null || o.embalagem === "" ? 0 : lerCentavos(o.embalagem);
    if (e === null || Number.isNaN(e) || e < 0 || e > MAX_CENTAVOS) return { ok: false, erro: `Porção de ${g} g: o custo da embalagem vai em reais (ex.: 0,80).` };
    if (porcoes.some((p) => p.gramas === g)) return { ok: false, erro: `A porção de ${g} g está repetida.` };
    porcoes.push({ gramas: g, embalagem: e });
  }
  porcoes.sort((a, b) => a.gramas - b.gramas);
  return { ok: true, porcoes };
}

/** A ficha guardada no banco, lida com desconfiança (o mesmo formato interno). */
export function fichaGuardada(v: unknown): Ficha | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const insumos = (Array.isArray(o.insumos) ? o.insumos : []).filter((i): i is Insumo => !!i && typeof i === "object"
    && typeof (i as Insumo).nome === "string" && Number.isSafeInteger((i as Insumo).qtd) && (i as Insumo).qtd > 0 && ehUnidade((i as Insumo).unidade)
    && Number.isSafeInteger((i as Insumo).preco) && Number.isSafeInteger((i as Insumo).qtdCompra) && (i as Insumo).qtdCompra > 0 && ehUnidade((i as Insumo).unidadeCompra)
    && UNIDADES[(i as Insumo).unidade].base === UNIDADES[(i as Insumo).unidadeCompra].base);
  const rendimento = Number.isSafeInteger(o.rendimento) && (o.rendimento as number) >= 0 ? (o.rendimento as number) : 0;
  const perda = Number.isSafeInteger(o.perda) && (o.perda as number) >= 0 && (o.perda as number) < CEM ? (o.perda as number) : 0;
  const assado = o.assado ? assadoGuardado(o.assado) : null;
  return assado ? { insumos: [], rendimento: 0, perda: 0, assado } : { insumos, rendimento, perda };
}
export function porcoesGuardadas(v: unknown): Porcao[] {
  return (Array.isArray(v) ? v : []).filter((p): p is Porcao => !!p && typeof p === "object"
    && Number.isSafeInteger((p as Porcao).gramas) && (p as Porcao).gramas > 0 && Number.isSafeInteger((p as Porcao).embalagem) && (p as Porcao).embalagem >= 0)
    .sort((a, b) => a.gramas - b.gramas);
}

/** A embalagem do peso livre: a da menor porção que comporta o peso (ou a da maior, se passar de todas). */
export function embalagemDoPeso(porcoes: Porcao[], gramas: number): number {
  if (!porcoes.length) return 0;
  return (porcoes.find((p) => p.gramas >= gramas) ?? porcoes[porcoes.length - 1]!).embalagem;
}

/** "1,8 kg" / "250 g". */
export function textoDoPeso(gramas: number): string {
  return gramas >= 1000 ? `${(gramas / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 3 })} kg` : `${gramas} g`;
}
