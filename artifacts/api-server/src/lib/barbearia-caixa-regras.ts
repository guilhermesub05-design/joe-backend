// ───────────────────────────────────────────────────────────
// melhorias-102 — Barbearia Pro, pacote 1: a comanda e o caixa. Sem banco, para dar
// para testar (o banco mora em lib/barbearia-caixa.ts).
//
// A comanda junta o que o cliente consumiu na cadeira e no balcão: o serviço do
// horário marcado (ou um avulso), os extras, os produtos de revenda e o bar. Cada
// item leva quem fez ou vendeu e a comissão dessa pessoa. Fechar pede que os
// pagamentos (dinheiro, Pix, débito, crédito — um ou vários) somem o total mais a
// caixinha, que vai inteira para o barbeiro escolhido.
//
// O fechamento das comissões soma o que o barbeiro tem a receber (os repasses
// pendentes no Financeiro) e abate os vales e o consumo dele, do mais antigo
// para o mais novo. O que sobra de vale fica para o próximo fechamento.
// ───────────────────────────────────────────────────────────
import { lerCentavos, lerPontos, reais, CEM } from "./precificacao-regras.ts";

type Lido<T> = { ok: true; valor: T } | { ok: false; erro: string };
const campo = (o: unknown): Record<string, unknown> => (o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>) : {});
const textoLimpo = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "");

export const TIPOS_DE_PRODUTO = { revenda: "Revenda", bar: "Bar" } as const;
export type TipoDeProduto = keyof typeof TIPOS_DE_PRODUTO;
export const TIPOS_DE_ITEM = { servico: "Serviço", produto: "Revenda", bar: "Bar" } as const;
export type TipoDeItem = keyof typeof TIPOS_DE_ITEM;
export const ehTipoDeItem = (v: unknown): v is TipoDeItem => typeof v === "string" && Object.prototype.hasOwnProperty.call(TIPOS_DE_ITEM, v);
export const FORMAS = { dinheiro: "Dinheiro", pix: "Pix", debito: "Débito", credito: "Crédito" } as const;
export type Forma = keyof typeof FORMAS;
export const ehForma = (v: unknown): v is Forma => typeof v === "string" && Object.prototype.hasOwnProperty.call(FORMAS, v);

export const MAX_QTD = 99;
export const MAX_ESTOQUE = 1_000_000;
export const MAX_PRECO = 10_000_000; // R$ 100 mil
export const MAX_FORMAS = 6;
export const CLIENTE_AVULSO = "Cliente avulso";

/** Um número inteiro de `min` a `max`. Vazio → null; inválido → NaN. */
export function inteiro(v: unknown, min: number, max: number): number | null {
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) return null;
  const n = typeof v === "number" ? v : /^\s*\d+\s*$/.test(String(v)) ? Number(String(v).trim()) : NaN;
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : NaN;
}

// ── Os produtos (revenda e bar) ───────────────────────────────────────
export interface Produto {
  nome: string;
  tipo: TipoDeProduto;
  preco: number; // centavos
  custo: number | null; // centavos
  /** null = sem controle de estoque (o café da casa, por exemplo). */
  estoque: number | null;
  minimo: number;
  comissao: number; // pontos: a de quem vendeu
  /** melhorias-107: quantos dias dura (para lembrar a recompra); null, não lembra. */
  duracao: number | null;
}

export function lerProduto(corpo: unknown): Lido<Produto> {
  const o = campo(corpo);
  const nome = textoLimpo(o.nome, 60);
  if (!nome) return { ok: false, erro: "Digite o nome do produto (até 60 letras)." };
  const tipo: TipoDeProduto = o.tipo === "bar" ? "bar" : "revenda";
  const preco = lerCentavos(o.preco);
  if (preco === null || Number.isNaN(preco) || preco <= 0 || preco > MAX_PRECO) return { ok: false, erro: "Preço de venda: maior que zero (ex.: 39,90)." };
  const custo = lerCentavos(o.custo);
  if (custo !== null && (Number.isNaN(custo) || custo > MAX_PRECO)) return { ok: false, erro: "Custo: um valor em reais (ou deixe em branco)." };
  const estoque = inteiro(o.estoque, 0, MAX_ESTOQUE);
  if (estoque !== null && Number.isNaN(estoque)) return { ok: false, erro: "Estoque: um número inteiro, de 0 para cima (ou deixe em branco para não controlar)." };
  const minimo = inteiro(o.minimo, 0, MAX_ESTOQUE) ?? 0;
  if (Number.isNaN(minimo)) return { ok: false, erro: "Estoque mínimo: um número inteiro, de 0 para cima." };
  const comissao = lerPontos(o.comissao) ?? 0;
  if (Number.isNaN(comissao)) return { ok: false, erro: "Comissão: de 0% a 100%." };
  const duracao = inteiro(o.duracao, 1, 365);
  if (duracao !== null && Number.isNaN(duracao)) return { ok: false, erro: "Dura quantos dias: de 1 a 365 (ou em branco, para não lembrar a recompra)." };
  return { ok: true, valor: { nome, tipo, preco, custo, estoque, minimo: estoque === null ? 0 : minimo, comissao, duracao } };
}

/** Acabou de cruzar o mínimo (ou zerou): é a hora do aviso — uma vez, não a cada venda. */
export function cruzouOMinimo(antes: number, depois: number, minimo: number): boolean {
  return antes > minimo && depois <= minimo;
}

// ── A comissão de cada item ───────────────────────────────────────────
/** Produto e bar: a comissão do produto sobre o que foi vendido (o dono na cadeira não tem repasse). */
export function comissaoDoProduto(precoUnitario: number, quantidade: number, comissao: number, dono: boolean): number {
  if (dono || comissao <= 0) return 0;
  return Math.round((precoUnitario * quantidade * comissao) / CEM);
}

// ── O fechamento da comanda ───────────────────────────────────────────
export interface Pagamento { forma: Forma; valor: number; pixId: number | null }

/** Os pagamentos têm de somar exatamente o devido (o total da comanda mais a caixinha). */
export function lerPagamentos(lista: unknown, devido: number): Lido<Pagamento[]> {
  if (!Array.isArray(lista) || !lista.length) return { ok: false, erro: "Diga como o cliente pagou." };
  if (lista.length > MAX_FORMAS) return { ok: false, erro: `No máximo ${MAX_FORMAS} formas de pagamento numa comanda.` };
  const pagamentos: Pagamento[] = [];
  for (const x of lista) {
    const o = campo(x);
    if (!ehForma(o.forma)) return { ok: false, erro: "Escolha a forma de pagamento: dinheiro, Pix, débito ou crédito." };
    const valor = lerCentavos(o.valor);
    if (valor === null || Number.isNaN(valor) || valor <= 0 || valor > MAX_PRECO) return { ok: false, erro: `${FORMAS[o.forma]}: digite um valor maior que zero.` };
    const id = Number(o.pix_id);
    pagamentos.push({ forma: o.forma, valor, pixId: o.forma === "pix" && Number.isSafeInteger(id) && id > 0 ? id : null });
  }
  const soma = pagamentos.reduce((t, p) => t + p.valor, 0);
  if (soma < devido) return { ok: false, erro: `Faltam ${reais(devido - soma)} para fechar a comanda.` };
  if (soma > devido) return { ok: false, erro: `Os pagamentos passam ${reais(soma - devido)} do total. Se teve troco, lance só o que ficou no caixa.` };
  return { ok: true, valor: pagamentos };
}

/** A taxa da maquininha e do Pix (a do perfil da barbearia); dinheiro não paga taxa. */
export function taxaDoPagamento(p: Pick<Pagamento, "forma" | "valor">, taxa: number): number {
  return p.forma === "dinheiro" || taxa <= 0 ? 0 : Math.round((p.valor * taxa) / CEM);
}

export interface ItemDaConta { barbeiroId: number | null; barbeiroNome: string | null; comissao: number }
export interface RepasseDaComanda { barbeiroId: number; nome: string; comissao: number; caixinha: number; total: number }
/** O que cada barbeiro recebe da comanda: as comissões dos itens dele e a caixinha. */
export function repassesDaComanda(itens: ItemDaConta[], caixinha: { barbeiroId: number; nome: string; valor: number } | null): RepasseDaComanda[] {
  const mapa = new Map<number, RepasseDaComanda>();
  const de = (id: number, nome: string) => {
    let r = mapa.get(id);
    if (!r) { r = { barbeiroId: id, nome, comissao: 0, caixinha: 0, total: 0 }; mapa.set(id, r); }
    return r;
  };
  for (const i of itens) if (i.barbeiroId !== null && i.comissao > 0) de(i.barbeiroId, i.barbeiroNome ?? "Barbeiro").comissao += i.comissao;
  if (caixinha && caixinha.valor > 0) de(caixinha.barbeiroId, caixinha.nome).caixinha += caixinha.valor;
  return [...mapa.values()].map((r) => ({ ...r, total: r.comissao + r.caixinha })).filter((r) => r.total > 0);
}

// ── O fechamento das comissões (vales e consumo abatidos) ─────────────
export interface Pendente { id: number; valor: number }
export interface Desconto { id: number; aberto: number }
export interface PlanoDoFechamento {
  comissoes: number; // o que o barbeiro tinha a receber
  descontos: number; // o que foi abatido (vales e consumo)
  pagar: number; // o que sai do caixa agora
  repasses: { id: number; acao: "abater" | "reduzir" | "pagar"; valor: number; abatido: number }[];
  vales: { id: number; abatido: number }[];
  sobra: number; // vale que fica para o próximo fechamento
}

/** Os repasses e os descontos já em ordem (do mais antigo para o mais novo). */
export function planoDoFechamento(repasses: Pendente[], descontos: Desconto[]): PlanoDoFechamento {
  const comissoes = repasses.reduce((t, r) => t + Math.max(0, r.valor), 0);
  const totalDescontos = descontos.reduce((t, d) => t + Math.max(0, d.aberto), 0);
  const aplicado = Math.min(comissoes, totalDescontos);
  let resto = aplicado;
  const rs: PlanoDoFechamento["repasses"] = repasses.map((r) => {
    const v = Math.max(0, r.valor);
    if (resto >= v) { resto -= v; return { id: r.id, acao: "abater", valor: 0, abatido: v }; }
    if (resto > 0) { const a = resto; resto = 0; return { id: r.id, acao: "reduzir", valor: v - a, abatido: a }; }
    return { id: r.id, acao: "pagar", valor: v, abatido: 0 };
  });
  resto = aplicado;
  const vs: PlanoDoFechamento["vales"] = [];
  for (const d of descontos) {
    if (resto <= 0) break;
    const a = Math.min(Math.max(0, d.aberto), resto);
    if (a > 0) { vs.push({ id: d.id, abatido: a }); resto -= a; }
  }
  return { comissoes, descontos: aplicado, pagar: comissoes - aplicado, repasses: rs, vales: vs, sobra: totalDescontos - aplicado };
}

// ── O Pix pelo Asaas da barbearia ─────────────────────────────────────
export const referenciaDaComanda = (id: number): string => `joe-comanda-${id}`;
export function comandaDaReferencia(v: unknown): number | null {
  const m = /^joe-comanda-(\d{1,12})$/.exec(String(v ?? ""));
  const n = m ? Number(m[1]) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
const PAGOS = new Set(["RECEIVED", "CONFIRMED", "RECEIVED_IN_CASH"]);
/** Um pagamento do Asaas que paga o Pix: recebido e de pelo menos o valor pedido. */
export function pagaOPix(pagamento: { status: string; valor: number }, centavos: number): boolean {
  return PAGOS.has(String(pagamento.status).toUpperCase()) && Math.round(pagamento.valor * 100) >= centavos;
}
