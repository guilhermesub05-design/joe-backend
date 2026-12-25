// ─────────────────────────────────────────────────────────────────────────────
// A Central de Relatórios do financeiro: a conta (pura, testável sem banco)
//
// Regime de CAIXA: o mês conta o que foi pago e recebido nele (liquidado_em),
// do mesmo jeito que o saldo e os KPIs do Hub Financeiro. Um repasse pago em
// outubro de uma venda de setembro entra em outubro.
//
// Dinheiro em CENTAVOS inteiros, do começo ao fim. O CSV sai pronto para o
// Excel em português: ponto e vírgula, vírgula decimal, UTF-8 com BOM — e com
// a proteção contra fórmula em toda célula de texto (uma descrição começando
// com "=" viraria fórmula na planilha do contador).
// ─────────────────────────────────────────────────────────────────────────────
import { dataBr, nomeDoMes, primeiroDia, ultimoDia, somarDias } from "./financeiro-regras.ts";

export type LancamentoDoRelatorio = {
  id: number;
  tipo: "receita" | "despesa";
  origem: "manual" | "split";
  descricao: string;
  categoria: string | null;
  valor: number;
  taxa: number;
  taxaQuem: "parceiro" | "empresa" | null;
  vencimento: string;
  status: "pendente" | "liquidado";
  liquidadoEm: string | null;
  liquidadoPorNome: string | null;
  recebedorId: number | null;
  recebedorNome: string | null;
};

export type EntradaDoRelatorio = {
  mes: string;
  hoje: string;
  /** Tudo o que foi liquidado (pago ou recebido) dentro do mês. */
  doMes: readonly LancamentoDoRelatorio[];
  /** Os repasses de split ainda pendentes, de qualquer mês. */
  repassesEmAberto: readonly LancamentoDoRelatorio[];
  /** O saldo inicial do caixa, se a empresa informou um. */
  inicial: { valor: number; data: string } | null;
  /** Entradas menos saídas liquidadas antes do dia 1º (a partir do saldo inicial, se houver). */
  movimentoAntes: number;
};

const SEM_CATEGORIA = "Sem categoria";
const somar = (xs: readonly number[]) => xs.reduce((s, x) => s + x, 0);
const saida = (l: LancamentoDoRelatorio) => l.valor + l.taxa;

function porCategoria(itens: readonly { categoria: string | null; total: number }[]) {
  const m = new Map<string, { categoria: string; centavos: number; n: number }>();
  for (const i of itens) {
    const c = i.categoria?.trim() || SEM_CATEGORIA;
    const x = m.get(c) ?? { categoria: c, centavos: 0, n: 0 };
    x.centavos += i.total; x.n++;
    m.set(c, x);
  }
  return [...m.values()].sort((a, b) => b.centavos - a.centavos || a.categoria.localeCompare(b.categoria, "pt-BR"));
}

export function montarRelatorio(e: EntradaDoRelatorio) {
  const de = primeiroDia(e.mes), ate = ultimoDia(e.mes);
  const doMes = e.doMes.filter((l) => l.status === "liquidado" && l.liquidadoEm !== null && l.liquidadoEm >= de && l.liquidadoEm <= ate);
  const receitas = doMes.filter((l) => l.tipo === "receita");
  const despesas = doMes.filter((l) => l.tipo === "despesa");
  const repassesPagos = despesas.filter((l) => l.origem === "split");
  const operacionais = despesas.filter((l) => l.origem !== "split");

  // ── DRE ──
  const receitaBruta = somar(receitas.map((l) => l.valor));
  const repasses = somar(repassesPagos.map((l) => l.valor));
  const taxas = somar(despesas.map((l) => l.taxa));
  const receitaLiquida = receitaBruta - repasses - taxas;
  const despesasOperacionais = somar(operacionais.map((l) => l.valor));
  const resultado = receitaLiquida - despesasOperacionais;
  const dre = {
    receita_bruta: receitaBruta, receitas_n: receitas.length,
    repasses, repasses_n: repassesPagos.length,
    taxas,
    receita_liquida: receitaLiquida,
    despesas: despesasOperacionais, despesas_n: operacionais.length,
    despesas_por_categoria: porCategoria(operacionais.map((l) => ({ categoria: l.categoria, total: l.valor }))),
    resultado,
    /** Resultado sobre a receita bruta, em pontos-base (1.234 = 12,34%); null sem receita. */
    margem_pontos: receitaBruta > 0 ? Math.round((resultado * 10000) / receitaBruta) : null,
  };

  // ── Contas pagas no mês ──
  const ordem = (a: LancamentoDoRelatorio, b: LancamentoDoRelatorio) => (a.liquidadoEm! < b.liquidadoEm! ? -1 : a.liquidadoEm! > b.liquidadoEm! ? 1 : a.id - b.id);
  const pagasItens = [...despesas].sort(ordem).map((l) => ({
    id: l.id, data: l.liquidadoEm!, descricao: l.descricao, categoria: l.categoria, recebedor: l.recebedorNome,
    origem: l.origem, valor: l.valor, taxa: l.taxa, total: saida(l), por: l.liquidadoPorNome,
  }));
  const pagas = {
    itens: pagasItens,
    total: somar(pagasItens.map((i) => i.total)),
    n: pagasItens.length,
    por_categoria: porCategoria(pagasItens.map((i) => ({ categoria: i.origem === "split" ? "Repasse a parceiro" : i.categoria, total: i.total }))),
  };

  // ── Fluxo de caixa diário ──
  // O saldo segue a mesma regra do Hub: com saldo inicial, só conta a partir
  // do dia dele; antes disso o caixa não é conhecido (null).
  const entradasDia = new Map<string, number>(), saidasDia = new Map<string, number>();
  for (const l of doMes) {
    const m = l.tipo === "receita" ? entradasDia : saidasDia;
    m.set(l.liquidadoEm!, (m.get(l.liquidadoEm!) ?? 0) + (l.tipo === "receita" ? l.valor : saida(l)));
  }
  const ini = e.inicial;
  let corrente: number | null = ini ? (ini.data <= de ? ini.valor + e.movimentoAntes : null) : e.movimentoAntes;
  const abertura = corrente;
  const dias: { data: string; entradas: number; saidas: number; saldo: number | null }[] = [];
  for (let d = de; d <= ate; d = somarDias(d, 1)) {
    const ent = entradasDia.get(d) ?? 0, sai = saidasDia.get(d) ?? 0;
    if (ini && d < ini.data) { dias.push({ data: d, entradas: ent, saidas: sai, saldo: null }); continue; }
    if (corrente === null) corrente = ini!.valor; // o dia do saldo inicial, no meio do mês
    corrente += ent - sai;
    dias.push({ data: d, entradas: ent, saidas: sai, saldo: corrente });
  }
  const fluxo = {
    abertura,
    fechamento: dias.length ? dias[dias.length - 1]!.saldo : null,
    entradas: somar(dias.map((d) => d.entradas)),
    saidas: somar(dias.map((d) => d.saidas)),
    saldo_inicial_em: ini?.data ?? null,
    dias,
  };

  // ── Saldo de repasses (split) ──
  const porRec = new Map<string, { recebedor_id: number | null; nome: string; repassado: number; taxas: number; pagos_n: number; em_aberto: number; em_aberto_n: number; vencidos_n: number }>();
  const linhaDe = (l: LancamentoDoRelatorio) => {
    const k = l.recebedorId === null ? `#${l.recebedorNome ?? "?"}` : String(l.recebedorId);
    const x = porRec.get(k) ?? { recebedor_id: l.recebedorId, nome: l.recebedorNome ?? "Recebedor removido", repassado: 0, taxas: 0, pagos_n: 0, em_aberto: 0, em_aberto_n: 0, vencidos_n: 0 };
    porRec.set(k, x);
    return x;
  };
  for (const l of repassesPagos) { const x = linhaDe(l); x.repassado += l.valor; x.taxas += l.taxa; x.pagos_n++; }
  const emAberto = e.repassesEmAberto.filter((l) => l.status === "pendente" && l.tipo === "despesa" && l.origem === "split");
  for (const l of emAberto) { const x = linhaDe(l); x.em_aberto += l.valor; x.em_aberto_n++; if (l.vencimento < e.hoje) x.vencidos_n++; }
  const repassesRel = {
    por_recebedor: [...porRec.values()].sort((a, b) => (b.repassado + b.em_aberto) - (a.repassado + a.em_aberto) || a.nome.localeCompare(b.nome, "pt-BR")),
    repassado: repasses,
    taxas: somar(repassesPagos.map((l) => l.taxa)),
    em_aberto: somar(emAberto.map((l) => l.valor)),
    em_aberto_n: emAberto.length,
    vencidos_n: emAberto.filter((l) => l.vencimento < e.hoje).length,
    itens: [
      ...[...repassesPagos].sort(ordem).map((l) => ({ id: l.id, nome: l.recebedorNome ?? "Recebedor removido", descricao: l.descricao, situacao: "pago" as const, data: l.liquidadoEm!, valor: l.valor, taxa: l.taxa, quem: l.taxaQuem })),
      ...[...emAberto].sort((a, b) => (a.vencimento < b.vencimento ? -1 : a.vencimento > b.vencimento ? 1 : a.id - b.id))
        .map((l) => ({ id: l.id, nome: l.recebedorNome ?? "Recebedor removido", descricao: l.descricao, situacao: (l.vencimento < e.hoje ? "vencido" : "pendente") as "vencido" | "pendente", data: l.vencimento, valor: l.valor, taxa: l.taxa, quem: l.taxaQuem })),
    ],
  };

  // ── Taxas bancárias retidas ──
  const taxasItens = [...despesas].filter((l) => l.taxa > 0).sort(ordem).map((l) => ({
    id: l.id, data: l.liquidadoEm!, descricao: l.descricao, recebedor: l.recebedorNome, taxa: l.taxa, quem: l.taxaQuem,
  }));

  return {
    mes: e.mes, nome_do_mes: nomeDoMes(e.mes), de, ate,
    dre, pagas, fluxo, repasses: repassesRel,
    taxas: { itens: taxasItens, total: somar(taxasItens.map((t) => t.taxa)) },
  };
}

export type Relatorio = ReturnType<typeof montarRelatorio>;

/** Os números que a trilha guarda da exportação (e que a verificação mostra). */
export function totaisDoRelatorio(r: Relatorio) {
  return {
    receita_bruta: r.dre.receita_bruta, repasses: r.dre.repasses, taxas: r.dre.taxas,
    despesas: r.dre.despesas, resultado: r.dre.resultado,
    pagas_n: r.pagas.n, pagas_total: r.pagas.total,
    repasses_em_aberto: r.repasses.em_aberto,
  };
}

// ── O CSV para o contador ───────────────────────────────────────────────────
/** 123456 → "1234,56" (sem separador de milhar: é número para a planilha, não texto). */
export function numeroCsv(centavos: number): string {
  const neg = centavos < 0, a = Math.abs(Math.trunc(centavos));
  return `${neg ? "-" : ""}${Math.floor(a / 100)},${String(a % 100).padStart(2, "0")}`;
}

/** Uma célula de texto: entre aspas, aspas dobradas e nunca uma fórmula. */
export function textoCsv(v: unknown): string {
  let s = String(v ?? "").replace(/\u0000/g, "").replace(/\r?\n/g, " ");
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export type MetaDoRelatorio = {
  empresa: string;
  emitidoEm: Date;
  emitidoPor: string;
  codigo: string;
  seloSeq: number;
};

/** "17/10/2026 14:32" no horário de Brasília. */
export function dataHoraBr(d: Date): string {
  const p = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(d);
  const v = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${v("day")}/${v("month")}/${v("year")} ${v("hour") === "24" ? "00" : v("hour")}:${v("minute")}`;
}

export function relatorioCsv(r: Relatorio, meta: MetaDoRelatorio): string {
  const L: string[][] = [];
  const t = textoCsv, n = numeroCsv;
  const quem = (q: string | null) => (q === "empresa" ? "Empresa" : q === "parceiro" ? "Parceiro" : "");
  L.push([t("Relatório de auditoria financeira"), t(meta.empresa), t(r.nome_do_mes)]);
  L.push([t("Emitido em"), t(`${dataHoraBr(meta.emitidoEm)} (horário de Brasília)`), t("Por"), t(meta.emitidoPor)]);
  L.push([t("Código de verificação"), t(meta.codigo), t("Registro na trilha"), t(`#${meta.seloSeq}`)]);
  L.push([t("Regime"), t("Caixa: o que foi pago e recebido no mês")]);
  L.push([]);
  L.push([t("DRE")]);
  L.push([t("Linha"), t("Valor (R$)")]);
  L.push([t("Receita bruta"), n(r.dre.receita_bruta)]);
  L.push([t("(-) Repasses a parceiros"), n(-r.dre.repasses)]);
  L.push([t("(-) Taxas bancárias"), n(-r.dre.taxas)]);
  L.push([t("(=) Receita líquida"), n(r.dre.receita_liquida)]);
  for (const c of r.dre.despesas_por_categoria) L.push([t(`(-) ${c.categoria}`), n(-c.centavos)]);
  L.push([t("(=) Resultado do mês"), n(r.dre.resultado)]);
  L.push([]);
  L.push([t("Contas pagas no mês")]);
  L.push([t("Data"), t("Descrição"), t("Categoria"), t("Recebedor"), t("Valor (R$)"), t("Taxa (R$)"), t("Total (R$)"), t("Liquidado por")]);
  for (const i of r.pagas.itens) L.push([t(dataBr(i.data)), t(i.descricao), t(i.origem === "split" ? "Repasse a parceiro" : i.categoria ?? ""), t(i.recebedor ?? ""), n(i.valor), n(i.taxa), n(i.total), t(i.por ?? "")]);
  L.push([t("Total"), "", "", "", "", "", n(r.pagas.total), ""]);
  L.push([]);
  L.push([t("Repasses de split")]);
  L.push([t("Situação"), t("Data"), t("Recebedor"), t("Descrição"), t("Valor ao parceiro (R$)"), t("Taxa (R$)"), t("Quem absorve a taxa")]);
  for (const i of r.repasses.itens) L.push([t(i.situacao === "pago" ? "Pago" : i.situacao === "vencido" ? "Vencido" : "A pagar"), t(dataBr(i.data)), t(i.nome), t(i.descricao), n(i.valor), n(i.taxa), t(quem(i.quem))]);
  L.push([t("Repassado no mês"), "", "", "", n(r.repasses.repassado), n(r.repasses.taxas), ""]);
  L.push([t("Em aberto"), "", "", "", n(r.repasses.em_aberto), "", ""]);
  L.push([]);
  L.push([t("Taxas bancárias retidas")]);
  L.push([t("Data"), t("Descrição"), t("Recebedor"), t("Taxa (R$)"), t("Quem absorve")]);
  for (const i of r.taxas.itens) L.push([t(dataBr(i.data)), t(i.descricao), t(i.recebedor ?? ""), n(i.taxa), t(quem(i.quem))]);
  L.push([t("Total"), "", "", n(r.taxas.total), ""]);
  L.push([]);
  L.push([t("Confira a autenticidade em JOE › Histórico do caixa › Conferir relatório, com o código acima.")]);
  return "﻿" + L.map((linha) => linha.join(";")).join("\r\n") + "\r\n";
}
