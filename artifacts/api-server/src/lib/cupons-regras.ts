// ───────────────────────────────────────────────────────────
// melhorias-109 — Central 360º, pacote 2: os cupons (o de aniversário, o da data comemorativa e o "leve 2, pague 1").
// Sem banco, para dar para testar (o banco mora em lib/cupons.ts).
//
// O cupom é aplicado na comanda aberta (um por comanda). O desconto é contado de novo a cada mudança da comanda,
// sobre os itens em que o cupom vale (o que o clube cobriu não entra), e sai da casa: a comissão do barbeiro não muda.
// ───────────────────────────────────────────────────────────
import { CEM, lerCentavos, lerPontos, reais } from "./precificacao-regras.ts";
import { CATEGORIAS } from "./barbearia-regras.ts";

type Lido<T> = { ok: true; valor: T } | { ok: false; erro: string };
const campo = (o: unknown): Record<string, unknown> => (o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>) : {});
const texto = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "");
const NOME_DA_CATEGORIA: Record<string, string> = { corte: "corte", barba: "barba", combo: "combo", quimica: "química", acabamento: "acabamento", outro: "outros serviços" };

export type TipoDeCupom = "percentual" | "valor" | "leve2";
export type AlvoDoCupom = "tudo" | "servicos" | "categoria" | "produtos" | "bar" | "item";
export type QuandoVale = "sempre" | "periodo" | "aniversario";
export interface Cupom {
  nome: string;
  tipo: TipoDeCupom;
  valor: number; // pontos (percentual) ou centavos (valor); 0 no leve 2
  alvo: AlvoDoCupom;
  alvoRef: string | null; // a categoria, ou "servico:<id>" / "produto:<id>" / "bar:<id>"
  alvoNome: string | null; // o nome do item (para o resumo)
  quando: QuandoVale;
  de: string | null;
  ate: string | null;
  umaVez: boolean;
  minimo: number; // centavos; 0 = sem mínimo
}

const dataValida = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
/** O formulário do cupom. */
export function lerCupom(corpo: unknown, nomesDosItens: Map<string, string> = new Map()): Lido<Cupom> {
  const o = campo(corpo);
  const nome = texto(o.nome, 60);
  if (nome.length < 2) return { ok: false, erro: "Dê um nome ao cupom (ex.: Aniversário)." };
  const tipo: TipoDeCupom = o.tipo === "valor" ? "valor" : o.tipo === "leve2" ? "leve2" : "percentual";
  let valor = 0;
  if (tipo === "percentual") {
    const p = lerPontos(o.valor);
    if (p === null || Number.isNaN(p) || p < 100 || p > 10_000) return { ok: false, erro: "O desconto: de 1% a 100%." };
    valor = p;
  } else if (tipo === "valor") {
    const c = lerCentavos(o.valor);
    if (c === null || Number.isNaN(c) || c <= 0 || c > 10_000_00) return { ok: false, erro: "O desconto em reais: maior que zero (ex.: 10,00)." };
    valor = c;
  }
  const alvo: AlvoDoCupom = (["tudo", "servicos", "categoria", "produtos", "bar", "item"] as const).find((a) => a === o.alvo) ?? "tudo";
  let alvoRef: string | null = null, alvoNome: string | null = null;
  if (alvo === "categoria") {
    const cat = String(o.alvoRef ?? "");
    if (!CATEGORIAS.includes(cat as (typeof CATEGORIAS)[number])) return { ok: false, erro: "Escolha a categoria do serviço (corte, barba…)." };
    alvoRef = cat; alvoNome = NOME_DA_CATEGORIA[cat] ?? cat;
  } else if (alvo === "item") {
    const ref = String(o.alvoRef ?? "");
    if (!/^(servico|produto|bar):\d{1,9}$/.test(ref) || !nomesDosItens.has(ref)) return { ok: false, erro: "Escolha o serviço ou o produto do cupom." };
    alvoRef = ref; alvoNome = nomesDosItens.get(ref)!;
  }
  if (tipo === "leve2" && alvo === "tudo") return { ok: false, erro: "No “leve 2, pague 1”, escolha em que vale (um produto, os produtos, uma categoria…)." };
  const quando: QuandoVale = o.quando === "periodo" ? "periodo" : o.quando === "aniversario" ? "aniversario" : "sempre";
  let de: string | null = null, ate: string | null = null;
  if (quando === "periodo") {
    if (!dataValida(o.de) || !dataValida(o.ate) || o.ate < o.de) return { ok: false, erro: "O período: a data de início e a de fim (o fim depois do início)." };
    de = o.de; ate = o.ate;
  }
  let minimo = 0;
  if (o.minimo !== undefined && o.minimo !== null && String(o.minimo).trim() !== "") {
    const m = lerCentavos(o.minimo);
    if (m === null || Number.isNaN(m) || m < 0) return { ok: false, erro: "O mínimo da comanda: um valor em reais (ou em branco)." };
    minimo = m;
  }
  return { ok: true, valor: { nome, tipo, valor, alvo, alvoRef, alvoNome, quando, de, ate, umaVez: o.umaVez !== false && o.umaVez !== "false", minimo } };
}

const dataBr = (d: string): string => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
/** O presente do cupom ("20% de desconto em tudo"), sem as regras. */
export function presenteDoCupom(c: Pick<Cupom, "tipo" | "valor" | "alvo" | "alvoNome">): string {
  const quanto = c.tipo === "leve2" ? "leve 2, pague 1" : c.tipo === "valor" ? `${reais(c.valor)} de desconto` : `${(c.valor / 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}% de desconto`;
  const onde = c.alvo === "tudo" ? "em tudo" : c.alvo === "servicos" ? "nos serviços" : c.alvo === "produtos" ? "nos produtos de revenda" : c.alvo === "bar" ? "no bar" : `em ${c.alvoNome}`;
  return `${quanto} ${onde}`;
}
/** O cupom em uma linha, como a tela mostra. */
export function resumoDoCupom(c: Cupom): string {
  const quando = c.quando === "aniversario" ? "no mês do aniversário do cliente" : c.quando === "periodo" ? `de ${dataBr(c.de!)} a ${dataBr(c.ate!)}` : "sempre";
  const partes = [presenteDoCupom(c), quando];
  if (c.minimo) partes.push(`comanda a partir de ${reais(c.minimo)}`);
  if (c.umaVez) partes.push(c.quando === "aniversario" ? "1 vez por ano por cliente" : "1 vez por cliente");
  return partes.join(" · ");
}

// ── O desconto na comanda ─────────────────────────────────────────────
export type ItemDaConta = { tipo: string; ref: number | null; categoria: string | null; preco: number; quantidade: number; total: number; clube: number };
/** O item entra no cupom? */
export function itemEntra(c: Pick<Cupom, "alvo" | "alvoRef">, i: ItemDaConta): boolean {
  switch (c.alvo) {
    case "tudo": return true;
    case "servicos": return i.tipo === "servico";
    case "categoria": return i.tipo === "servico" && i.categoria === c.alvoRef;
    case "produtos": return i.tipo === "produto";
    case "bar": return i.tipo === "bar";
    case "item": return `${i.tipo}:${i.ref}` === c.alvoRef;
  }
}
/** O desconto do cupom sobre os itens (sem o que o clube cobriu). */
export function descontoDoCupom(c: Pick<Cupom, "tipo" | "valor" | "alvo" | "alvoRef">, itens: ItemDaConta[]): number {
  const entram = itens.filter((i) => itemEntra(c, i));
  const pago = (i: ItemDaConta) => Math.max(0, i.total - i.clube);
  const base = entram.reduce((t, i) => t + pago(i), 0);
  if (c.tipo === "percentual") return Math.min(base, Math.round((base * c.valor) / CEM));
  if (c.tipo === "valor") return Math.min(base, c.valor);
  // Leve 2, pague 1: de cada 2 unidades, a mais barata sai de graça (o que o clube cobriu não conta).
  const unidades: number[] = [];
  for (const i of entram) {
    const cobertas = i.clube > 0 && i.preco > 0 ? Math.min(i.quantidade, Math.round(i.clube / i.preco)) : 0;
    for (let n = 0; n < i.quantidade - cobertas; n++) unidades.push(i.preco);
  }
  unidades.sort((a, b) => b - a);
  const gratis = Math.floor(unidades.length / 2);
  return unidades.slice(unidades.length - gratis).reduce((t, x) => t + x, 0);
}

export type ContextoDoCupom = {
  hoje: string; temWhatsapp: boolean; aniversario: { dia: number; mes: number } | null; usosDoCliente: number; itens: ItemDaConta[];
};
/** O cupom vale nesta comanda? E quanto dá de desconto. */
export function cupomVale(c: Cupom & { ativo?: boolean }, x: ContextoDoCupom): { vale: boolean; motivo: string; desconto: number } {
  const nao = (motivo: string) => ({ vale: false, motivo, desconto: 0 });
  if (c.ativo === false) return nao("Este cupom foi desligado.");
  if (c.quando === "periodo" && (x.hoje < c.de! || x.hoje > c.ate!)) return nao(`Vale de ${dataBr(c.de!)} a ${dataBr(c.ate!)}.`);
  if (c.quando === "aniversario") {
    if (!x.temWhatsapp) return nao("Precisa do WhatsApp do cliente (o aniversário fica na ficha dele).");
    if (!x.aniversario) return nao("Anote o aniversário do cliente na ficha (aba Clientes).");
    if (x.aniversario.mes !== Number(x.hoje.slice(5, 7))) return nao(`Só no mês do aniversário (${String(x.aniversario.dia).padStart(2, "0")}/${String(x.aniversario.mes).padStart(2, "0")}).`);
  }
  if (c.umaVez) {
    if (!x.temWhatsapp) return nao("Precisa do WhatsApp do cliente (o cupom vale uma vez por cliente).");
    if (x.usosDoCliente > 0) return nao(c.quando === "aniversario" ? "O cliente já usou este cupom neste ano." : "O cliente já usou este cupom.");
  }
  const pago = x.itens.reduce((t, i) => t + Math.max(0, i.total - i.clube), 0);
  if (c.minimo && pago < c.minimo) return nao(`A comanda a partir de ${reais(c.minimo)}.`);
  const desconto = descontoDoCupom(c, x.itens);
  if (desconto <= 0) return nao(c.tipo === "leve2" ? "Ponha 2 itens em que o cupom vale." : "Nenhum item da comanda entra neste cupom.");
  return { vale: true, motivo: "", desconto };
}

/** A mensagem dos parabéns com o cupom (o link do WhatsApp na ficha). */
export const msgDeAniversario = (nome: string, cupom: string, casa: string): string => {
  const p = nome.trim().split(/\s+/)[0] ?? "";
  return `${p && !/^cliente$/i.test(p) ? `Feliz aniversário, ${p}!` : "Feliz aniversário!"} Neste mês você tem um presente aqui: ${cupom}. É só vir. — ${casa}`;
};
