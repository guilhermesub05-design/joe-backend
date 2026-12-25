// ─────────────────────────────────────────────────────────────────────────────
// O painel do período (melhorias-71), em Financeiro › Relatórios: os filtros rápidos (Hoje, Esta semana, Este mês,
// Este ano e Personalizado), os números do período comparados com o trecho anterior do mesmo tamanho, as entradas e
// saídas por hora, dia ou mês, a divisão da receita pelos pilares do CFO Virtual, o extrato com busca, o CSV para o
// contador e o resumo falado do JOE (o pedido para a IA e, sem IA, o resumo tirado das próprias contas).
// Regime de caixa, como a DRE: conta o que foi pago e recebido (liquidado) dentro do período. As contas da DRE são as
// mesmas (receita bruta − repasses − taxas − despesas): o resultado de "Este mês" bate com o da DRE do mês até hoje.
// ─────────────────────────────────────────────────────────────────────────────
import { lerData, somarDias, diasEntre, mesDe, primeiroDia, ultimoDia, somarMeses, nomeDoMes, rotuloDoMes, dataBr, type Lido } from "./financeiro-regras.ts";
import { PILARES, NOME_DO_PILAR, dividir, fatia, destinoDaCategoria, chaveDaCategoria, type ConfigCfo, type Destino, type Pilar } from "./cfo-regras.ts";
import { reais, porcento } from "./precificacao-regras.ts";
import { textoCsv, numeroCsv, dataHoraBr } from "./relatorios-regras.ts";

const ok = <T>(valor: T): Lido<T> => ({ ok: true, valor });
const erro = <T = never>(mensagem: string): Lido<T> => ({ ok: false, erro: mensagem });

// ── O período ───────────────────────────────────────────────────────────────
export const TIPOS_DE_PERIODO = ["hoje", "semana", "mes", "ano", "personalizado"] as const;
export type TipoDePeriodo = (typeof TIPOS_DE_PERIODO)[number];
export type Agrupamento = "hora" | "dia" | "mes";
export type Intervalo = { de: string; ate: string; dias: number; rotulo: string };
/** inteiro: na previsão, a semana, o mês e o ano vão até o fim (o que ainda vence conta); no caixa, até hoje. */
export type Periodo = Intervalo & { tipo: TipoDePeriodo; agrupar: Agrupamento; anterior: Intervalo & { nome: string }; inteiro?: boolean };
/** O maior período personalizado (3 anos). */
export const DIAS_MAX = 1096;
/** Até tantos dias o gráfico vai dia a dia; acima, mês a mês. */
export const DIAS_POR_DIA = 62;

const SEMANA = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const diaDaSemana = (d: string): number => { const [a, m, x] = d.split("-").map(Number) as [number, number, number]; return new Date(Date.UTC(a, m - 1, x)).getUTCDay(); };
/** "09/11" quando é do ano de referência; senão "09/11/2025". */
export function dataCurta(d: string, ref: string): string {
  const [a, m, x] = d.split("-");
  return d.slice(0, 4) === ref.slice(0, 4) ? `${x}/${m}` : `${x}/${m}/${a}`;
}
function intervalo(de: string, ate: string, ref: string): Intervalo {
  return { de, ate, dias: diasEntre(de, ate) + 1, rotulo: de === ate ? dataCurta(de, ref) : `${dataCurta(de, ref)} a ${dataCurta(ate, ref)}` };
}
/** A segunda-feira da semana de `d` (a semana comercial começa na segunda). */
export function segundaDaSemana(d: string): string { return somarDias(d, -((diaDaSemana(d) + 6) % 7)); }
/** O mesmo dia em outro mês, sem passar do último dia dele (31 → 30; 29/02 → 28/02). */
function mesmoDiaEm(ym: string, dia: string): string { const c = `${ym}-${dia}`, u = ultimoDia(ym); return c > u ? u : c; }

/**
 * O período pedido e o anterior do mesmo tamanho. Os de "até hoje" (semana, mês, ano) comparam com o MESMO TRECHO
 * do anterior: o dia 1º a 15 do mês com o 1º a 15 do mês passado, e não com o mês passado inteiro.
 */
export function resolverPeriodo(q: Record<string, unknown>, hoje: string, regime: "caixa" | "previsao" = "caixa"): Lido<Periodo> {
  const bruto = String(q.periodo ?? "").trim().toLowerCase();
  const tipo = (bruto === "" ? "mes" : bruto) as TipoDePeriodo;
  if (!TIPOS_DE_PERIODO.includes(tipo)) return erro("Período inválido: escolha Hoje, Esta semana, Este mês, Este ano ou Personalizado.");
  const fazer = (de: string, ate: string, agrupar: Agrupamento, antDe: string, antAte: string, nome: string): Periodo =>
    ({ tipo, agrupar, ...intervalo(de, ate, hoje), anterior: { ...intervalo(antDe, antAte, hoje), nome } });
  if (tipo === "hoje") { const ontem = somarDias(hoje, -1); return ok(fazer(hoje, hoje, "hora", ontem, ontem, "ontem")); }
  // Na previsão (melhorias-72), a semana, o mês e o ano inteiros, contra os anteriores inteiros: o que vence até o fim conta.
  if (regime === "previsao" && (tipo === "semana" || tipo === "mes" || tipo === "ano")) {
    const inteiro = (de: string, ate: string, agrupar: Agrupamento, antDe: string, antAte: string, nome: string): Periodo => ({ ...fazer(de, ate, agrupar, antDe, antAte, nome), inteiro: true });
    if (tipo === "semana") { const seg = segundaDaSemana(hoje); return ok(inteiro(seg, somarDias(seg, 6), "dia", somarDias(seg, -7), somarDias(seg, -1), "semana passada")); }
    if (tipo === "mes") { const ym = mesDe(hoje), ant = somarMeses(ym, -1); return ok(inteiro(primeiroDia(ym), ultimoDia(ym), "dia", primeiroDia(ant), ultimoDia(ant), "mês passado")); }
    const a = Number(hoje.slice(0, 4));
    return ok(inteiro(`${a}-01-01`, `${a}-12-31`, "mes", `${a - 1}-01-01`, `${a - 1}-12-31`, "ano passado"));
  }
  if (tipo === "semana") { const seg = segundaDaSemana(hoje); return ok(fazer(seg, hoje, "dia", somarDias(seg, -7), somarDias(hoje, -7), "semana passada")); }
  if (tipo === "mes") { const ym = mesDe(hoje), ant = somarMeses(ym, -1); return ok(fazer(primeiroDia(ym), hoje, "dia", primeiroDia(ant), mesmoDiaEm(ant, hoje.slice(8)), "mês passado")); }
  if (tipo === "ano") { const a = Number(hoje.slice(0, 4)); return ok(fazer(`${a}-01-01`, hoje, "mes", `${a - 1}-01-01`, mesmoDiaEm(`${a - 1}-${hoje.slice(5, 7)}`, hoje.slice(8)), "ano passado")); }
  const de = lerData(q.de, "Data inicial"), ate = lerData(q.ate, "Data final");
  if (!de.ok) return erro(de.erro);
  if (!ate.ok) return erro(ate.erro);
  if (!de.valor || !ate.valor) return erro("Escolha a data inicial e a data final.");
  if (de.valor > ate.valor) return erro("A data inicial vem depois da data final.");
  const dias = diasEntre(de.valor, ate.valor) + 1;
  if (dias > DIAS_MAX) return erro("Escolha um período de até 3 anos.");
  const agrupar: Agrupamento = dias === 1 ? "hora" : dias <= DIAS_POR_DIA ? "dia" : "mes";
  return ok(fazer(de.valor, ate.valor, agrupar, somarDias(de.valor, -dias), somarDias(de.valor, -1), dias === 1 ? "dia anterior" : "período anterior"));
}

/** "hoje, 15/11/2026", "esta semana, de 09/11/2026 a 15/11/2026", "novembro de 2026, de 01/11/2026 a 15/11/2026"… */
export function descreverPeriodo(p: Periodo): string {
  const faixa = `de ${dataBr(p.de)} a ${dataBr(p.ate)}`;
  if (p.tipo === "hoje") return `hoje, ${dataBr(p.de)}`;
  if (p.tipo === "semana") return `esta semana, ${faixa}`;
  if (p.tipo === "mes") return `${nomeDoMes(mesDe(p.de))}, ${faixa}`;
  if (p.tipo === "ano") return `o ano de ${p.de.slice(0, 4)}, ${faixa}`;
  return p.de === p.ate ? `o dia ${dataBr(p.de)}` : faixa;
}

// ── O regime (melhorias-72): Caixa (o que foi pago e recebido) ou Previsão (mais o que vence no período) ──
export const REGIMES = ["caixa", "previsao"] as const;
export type Regime = (typeof REGIMES)[number];
export const lerRegime = (v: unknown): Regime => (v === "previsao" ? "previsao" : "caixa");
export function descreverRegime(r: Regime): string {
  return r === "previsao" ? "Previsão: o que foi pago e recebido, mais o que está a receber e a pagar com vencimento no período" : "Caixa: o que foi pago e recebido no período";
}

// ── As somas do período (regime de caixa) ───────────────────────────────────
/** O que o banco soma do período, em centavos (só o que foi liquidado dentro dele). */
export type Somas = {
  bruta: number; brutaN: number;             // receitas recebidas
  repasses: number; repassesN: number;        // repasses de split pagos (o valor ao parceiro)
  repassesTaxa: number;                       // as taxas desses repasses (já dentro de `taxas`)
  taxas: number;                              // as taxas bancárias de todas as despesas pagas
  despesas: number; despesasN: number;        // as outras despesas pagas (sem a taxa)
};
export const SOMAS_ZERADAS: Somas = { bruta: 0, brutaN: 0, repasses: 0, repassesN: 0, repassesTaxa: 0, taxas: 0, despesas: 0, despesasN: 0 };

export type Totais = {
  receita_bruta: number; receitas_n: number; repasses: number; repasses_n: number; taxas: number;
  despesas: number; despesas_n: number; entradas: number; saidas: number; resultado: number; margem_pontos: number | null;
};
/** As linhas da DRE para qualquer período (as mesmas contas de lib/relatorios-regras.ts). */
export function totaisDe(s: Somas): Totais {
  const saidas = s.repasses + s.taxas + s.despesas, resultado = s.bruta - saidas;
  return {
    receita_bruta: s.bruta, receitas_n: s.brutaN, repasses: s.repasses, repasses_n: s.repassesN, taxas: s.taxas,
    despesas: s.despesas, despesas_n: s.despesasN, entradas: s.bruta, saidas, resultado,
    margem_pontos: s.bruta > 0 ? Math.round((resultado * 10000) / s.bruta) : null,
  };
}

/** A variação sobre o anterior em pontos-base (1.250 = +12,5%); null quando o anterior é zero e o atual não. */
export function variacao(atual: number, anterior: number): number | null {
  if (anterior === 0) return atual === 0 ? 0 : null;
  return Math.round(((atual - anterior) * 10000) / Math.abs(anterior));
}

// ── Os pilares do CFO Virtual no período ────────────────────────────────────
export type CategoriaDoPeriodo = { categoria: string | null; centavos: number; n: number };
export type PilarDoPainel = { chave: Pilar; nome: string; meta_pontos: number; planejado: number; gasto: number };
/** O destino de uma despesa (sem impostos separados, o imposto pago é custo da operação — como no CFO Virtual). */
export function destinoDaDespesa(categoria: string | null, cfg: ConfigCfo): Destino {
  const x = destinoDaCategoria(categoria, cfg);
  return x === "impostos" && cfg.impostos === 0 ? "operacao" : x;
}
/**
 * A receita real do período (a bruta menos os repasses e os impostos separados) dividida pelas metas de % do CFO
 * Virtual, e o que já saiu de cada pilar pelas despesas pagas (a categoria decide o pilar).
 */
export function pilaresDoPeriodo(s: Somas, categorias: readonly CategoriaDoPeriodo[], cfg: ConfigCfo) {
  const gasto: Record<Destino, number> = { lucro: 0, reserva: 0, operacao: 0, crescimento: 0, impostos: 0 };
  for (const c of categorias) gasto[destinoDaDespesa(c.categoria, cfg)] += c.centavos;
  const separado = cfg.impostos > 0 ? fatia(s.bruta, cfg.impostos) : 0;
  const real = Math.max(0, s.bruta - s.repasses - s.repassesTaxa - separado);
  const plano = dividir(real, cfg.metas);
  const itens: PilarDoPainel[] = PILARES.map((p) => ({ chave: p, nome: NOME_DO_PILAR[p], meta_pontos: cfg.metas[p], planejado: plano[p], gasto: gasto[p] }));
  return { receita_real: real, impostos_separados: separado, impostos_pagos: gasto.impostos, itens };
}
/** As categorias de despesa que mais pesaram (juntando grafias da mesma categoria, como o CFO). */
export function maioresCategorias(categorias: readonly CategoriaDoPeriodo[], cfg: ConfigCfo, n = 6) {
  const m = new Map<string, { categoria: string; centavos: number; n: number; pilar: Destino }>();
  for (const c of categorias) {
    const k = chaveDaCategoria(c.categoria);
    const x = m.get(k) ?? { categoria: (c.categoria ?? "").trim() || "Sem categoria", centavos: 0, n: 0, pilar: destinoDaDespesa(c.categoria, cfg) };
    x.centavos += c.centavos; x.n += c.n;
    m.set(k, x);
  }
  return [...m.values()].sort((a, b) => b.centavos - a.centavos || a.categoria.localeCompare(b.categoria, "pt-BR")).slice(0, n);
}

// ── O gráfico de entradas e saídas ──────────────────────────────────────────
export type PontoDaSerie = { chave: string; rotulo: string; entradas: number; saidas: number };
/** Um ponto por hora (Hoje ou um dia só), por dia (até 62 dias) ou por mês — com os vazios preenchidos com zero. */
export function montarSerie(p: Periodo, linhas: readonly { k: string | number; entradas: number; saidas: number }[]): PontoDaSerie[] {
  const por = new Map(linhas.map((l) => [String(l.k), l]));
  const ponto = (k: string, rotulo: string): PontoDaSerie => { const l = por.get(k); return { chave: k, rotulo, entradas: l?.entradas ?? 0, saidas: l?.saidas ?? 0 }; };
  const s: PontoDaSerie[] = [];
  if (p.agrupar === "hora") {
    for (let h = 0; h < 24; h++) s.push(ponto(String(h), `${String(h).padStart(2, "0")}h`));
    // Registrado em outro dia (um pagamento lançado depois, com a data de hoje): sem a hora certa, fica à parte.
    if (por.has("-1")) s.push(ponto("-1", "Sem hora"));
    return s;
  }
  if (p.agrupar === "dia") {
    for (let d = p.de; d <= p.ate; d = somarDias(d, 1)) s.push(ponto(d, p.tipo === "semana" ? `${SEMANA[diaDaSemana(d)]} ${d.slice(8)}` : dataCurta(d, p.ate)));
    return s;
  }
  for (let ym = mesDe(p.de); ym <= mesDe(p.ate); ym = somarMeses(ym, 1)) s.push(ponto(ym, rotuloDoMes(ym, p.ate)));
  return s;
}

// ── O extrato ───────────────────────────────────────────────────────────────
export type LancamentoDoPainel = {
  id: number; tipo: string; origem: string; descricao: string; categoria: string | null; valor: number; taxa: number;
  vencimento: string; status: string; liquidadoEm: string | null; por: string | null; recebedor: string | null;
};
export type Situacao = "recebido" | "pago" | "a_receber" | "a_pagar" | "vencido";
export const NOME_DA_SITUACAO: Record<Situacao, string> = { recebido: "Recebido", pago: "Pago", a_receber: "A receber", a_pagar: "A pagar", vencido: "Vencido" };
export type DestinoDoExtrato = Destino | "repasse";
export const NOME_DO_DESTINO: Record<DestinoDoExtrato, string> = { ...NOME_DO_PILAR, impostos: "Impostos", repasse: "Repasse a parceiro" };
export type LinhaDoExtrato = {
  id: number; data: string; tipo: "receita" | "despesa"; origem: "manual" | "split"; descricao: string; categoria: string | null;
  recebedor: string | null; pilar: DestinoDoExtrato | null; valor: number; taxa: number; total: number; situacao: Situacao; por: string | null;
};
/** Uma linha: o liquidado na data em que foi pago/recebido; o pendente na data de vencimento. O total sai com sinal. */
export function linhaDoExtrato(l: LancamentoDoPainel, hoje: string, cfg: ConfigCfo): LinhaDoExtrato {
  const receita = l.tipo === "receita", liquidado = l.status === "liquidado", split = l.origem === "split";
  const situacao: Situacao = liquidado ? (receita ? "recebido" : "pago") : l.vencimento < hoje ? "vencido" : receita ? "a_receber" : "a_pagar";
  return {
    id: l.id, data: liquidado && l.liquidadoEm ? l.liquidadoEm : l.vencimento, tipo: receita ? "receita" : "despesa", origem: split ? "split" : "manual",
    descricao: l.descricao, categoria: l.categoria?.trim() || null, recebedor: l.recebedor,
    pilar: receita ? null : split ? "repasse" : destinoDaDespesa(l.categoria, cfg),
    valor: l.valor, taxa: l.taxa, total: receita ? l.valor : -(l.valor + l.taxa), situacao, por: liquidado ? l.por : null,
  };
}

export const SITUACOES_DO_FILTRO = ["todos", "liquidados", "pendentes"] as const;
export type SituacaoDoFiltro = (typeof SITUACOES_DO_FILTRO)[number];
export const BUSCA_MAX = 80;
export const normalizarBusca = (s: string): string => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
/** O texto em que a busca procura (a tela faz igual): descrição, categoria, recebedor, pilar, situação, tipo, valor e data. */
export function textoDaLinha(l: LinhaDoExtrato): string {
  const v = Math.abs(l.total);
  return normalizarBusca([
    l.descricao, l.categoria ?? "", l.recebedor ?? "", l.pilar ? NOME_DO_DESTINO[l.pilar] : "", NOME_DA_SITUACAO[l.situacao],
    l.tipo === "receita" ? "entrada receita" : "saida despesa", reais(v).replace("R$ ", ""), numeroCsv(v), dataBr(l.data),
  ].join(" "));
}
/** Todas as palavras da busca precisam aparecer (sem acento e sem diferença de maiúscula). */
export function filtrarExtrato(linhas: readonly LinhaDoExtrato[], busca: string, situacao: SituacaoDoFiltro): LinhaDoExtrato[] {
  const termos = normalizarBusca(busca).split(" ").filter(Boolean);
  return linhas.filter((l) => {
    const feito = l.situacao === "recebido" || l.situacao === "pago";
    if (situacao === "liquidados" && !feito) return false;
    if (situacao === "pendentes" && feito) return false;
    if (!termos.length) return true;
    const t = textoDaLinha(l);
    return termos.every((x) => t.includes(x));
  });
}
export function lerFiltro(b: Record<string, unknown>): { busca: string; situacao: SituacaoDoFiltro } {
  const busca = String(b.busca ?? "").replace(/\s+/g, " ").trim().slice(0, BUSCA_MAX);
  const s = String(b.situacao ?? "");
  return { busca, situacao: (SITUACOES_DO_FILTRO as readonly string[]).includes(s) ? (s as SituacaoDoFiltro) : "todos" };
}

// ── O painel ────────────────────────────────────────────────────────────────
export type DadosDoPainel = {
  periodo: Periodo; hoje: string; regime?: Regime;
  atual: Somas; anterior: Somas;
  categorias: CategoriaDoPeriodo[];
  serie: { k: string | number; entradas: number; saidas: number }[];
  ia: { tokens: number; chamadas: number; anterior: number; recargas: number; recargasN: number };
  pendentes: { aPagar: number; aPagarN: number; aReceber: number; aReceberN: number; vencidosN: number };
  lancamentos: LancamentoDoPainel[];
  truncado: boolean;
};
const kpi = (atual: number, anterior: number) => ({ valor: atual, anterior, variacao_pontos: variacao(atual, anterior) });

export function montarPainel(d: DadosDoPainel, cfg: ConfigCfo) {
  const t = totaisDe(d.atual), ta = totaisDe(d.anterior);
  const pilares = pilaresDoPeriodo(d.atual, d.categorias, cfg);
  const lucro = pilares.itens.find((p) => p.chave === "lucro")!, operacao = pilares.itens.find((p) => p.chave === "operacao")!;
  return {
    periodo: d.periodo, hoje: d.hoje, regime: d.regime ?? "caixa",
    totais: t,
    kpis: {
      faturamento: { ...kpi(t.entradas, ta.entradas), n: t.receitas_n },
      saidas: { ...kpi(t.saidas, ta.saidas), operacao: operacao.gasto, repasses: t.repasses, taxas: t.taxas },
      ia: { ...kpi(d.ia.tokens, d.ia.anterior), chamadas: d.ia.chamadas, recargas_centavos: d.ia.recargas, recargas_n: d.ia.recargasN },
      resultado: { ...kpi(t.resultado, ta.resultado), margem_pontos: t.margem_pontos, lucro_planejado: lucro.planejado, lucro_meta_pontos: lucro.meta_pontos },
    },
    serie: montarSerie(d.periodo, d.serie),
    pilares,
    categorias: maioresCategorias(d.categorias, cfg),
    pendentes: { a_pagar: d.pendentes.aPagar, a_pagar_n: d.pendentes.aPagarN, a_receber: d.pendentes.aReceber, a_receber_n: d.pendentes.aReceberN, vencidos_n: d.pendentes.vencidosN },
    extrato: d.lancamentos.map((l) => linhaDoExtrato(l, d.hoje, cfg)),
    truncado: d.truncado,
  };
}
export type Painel = ReturnType<typeof montarPainel>;

// ── O CSV para o contador ───────────────────────────────────────────────────
export type MetaDaExportacao = { empresa: string; emitidoEm: Date; emitidoPor: string; codigo: string; seloSeq: number };
const variacaoEmTexto = (v: number | null): string => (v === null ? "novo" : `${v > 0 ? "+" : ""}${porcento(v)}`);
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

export function descricaoDoFiltro(f: { busca: string; situacao: SituacaoDoFiltro }): string {
  return [f.busca ? `busca “${f.busca}”` : "", f.situacao === "liquidados" ? "só recebidos e pagos" : f.situacao === "pendentes" ? "só pendentes" : ""].filter(Boolean).join(" · ");
}

export function csvDoPainel(pn: Painel, linhas: readonly LinhaDoExtrato[], meta: MetaDaExportacao, filtro: { busca: string; situacao: SituacaoDoFiltro }): string {
  const t = textoCsv, n = numeroCsv, L: string[][] = [];
  const p = pn.periodo, k = pn.kpis, T = pn.totais;
  // A variação vai como número (39,73 = +39,73%), para a planilha; sem anterior, "novo".
  const vr = (v: number | null): string => (v === null ? t("novo") : n(v));
  L.push([t("Relatório financeiro do período"), t(meta.empresa), t(capital(descreverPeriodo(p)))]);
  L.push([t("Emitido em"), t(`${dataHoraBr(meta.emitidoEm)} (horário de Brasília)`), t("Por"), t(meta.emitidoPor)]);
  L.push([t("Código de verificação"), t(meta.codigo), t("Registro na trilha"), t(`#${meta.seloSeq}`)]);
  L.push([t("Regime"), t(descreverRegime(pn.regime))]);
  const filtroTxt = descricaoDoFiltro(filtro);
  if (filtroTxt) L.push([t("Filtro do extrato"), t(filtroTxt)]);
  L.push([]);
  L.push([t("Resumo"), t("No período (R$)"), t(`Anterior: ${p.anterior.rotulo} (R$)`), t("Variação (%)")]);
  L.push([t("Faturamento bruto"), n(k.faturamento.valor), n(k.faturamento.anterior), vr(k.faturamento.variacao_pontos)]);
  L.push([t("(-) Repasses a parceiros"), n(-T.repasses), "", ""]);
  L.push([t("(-) Taxas bancárias"), n(-T.taxas), "", ""]);
  L.push([t("(-) Despesas"), n(-T.despesas), "", ""]);
  L.push([t("Saídas no total"), n(-k.saidas.valor), n(-k.saidas.anterior), vr(k.saidas.variacao_pontos)]);
  L.push([t("(=) Resultado"), n(k.resultado.valor), n(k.resultado.anterior), vr(k.resultado.variacao_pontos)]);
  L.push([t("Consumo de IA (tokens)"), String(k.ia.valor), String(k.ia.anterior), vr(k.ia.variacao_pontos)]);
  L.push([t("Recargas de IA pagas (R$)"), n(k.ia.recargas_centavos), "", ""]);
  L.push([]);
  L.push([t(`Divisão pelo CFO Virtual (receita real ${reais(pn.pilares.receita_real)})`), t("Meta"), t("Planejado (R$)"), t("Gasto (R$)")]);
  for (const x of pn.pilares.itens) L.push([t(x.nome), t(porcento(x.meta_pontos)), n(x.planejado), n(x.gasto)]);
  L.push([]);
  L.push([t("Extrato"), t("Situação"), t("Tipo"), t("Descrição"), t("Categoria"), t("Pilar do CFO"), t("Recebedor"), t("Valor (R$)"), t("Taxa (R$)"), t("Total (R$)")]);
  for (const l of linhas) {
    L.push([t(dataBr(l.data)), t(NOME_DA_SITUACAO[l.situacao]), t(l.tipo === "receita" ? "Entrada" : "Saída"), t(l.descricao), t(l.categoria ?? ""),
      t(l.pilar ? NOME_DO_DESTINO[l.pilar] : ""), t(l.recebedor ?? ""), n(l.valor), n(l.taxa), n(l.total)]);
  }
  L.push([t("Total do extrato"), "", "", t(`${linhas.length} lançamento(s)`), "", "", "", "", "", n(linhas.reduce((s, l) => s + l.total, 0))]);
  return "﻿" + L.map((x) => x.join(";")).join("\r\n") + "\r\n";
}

// ── O resumo falado do JOE ──────────────────────────────────────────────────
export const PERGUNTA_MAX = 300;
export function lerPergunta(v: unknown): Lido<string | null> {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  if (!s) return ok(null);
  if (s.length > PERGUNTA_MAX) return erro(`A pergunta passa de ${PERGUNTA_MAX} letras: resuma um pouco.`);
  return ok(s);
}

export const SISTEMA_BRIEFING = [
  "Você é o JOE, o CFO virtual de uma pequena ou média empresa brasileira. A sua resposta vai ser LIDA EM VOZ ALTA.",
  "Escreva em português do Brasil como quem fala: frases curtas e diretas, sem listas, sem títulos, sem markdown, sem emojis.",
  "No máximo 4 frases e 80 palavras. Arredonde os valores para reais inteiros (R$ 12.340), sem centavos.",
  "Use SOMENTE os números do pedido. Nunca invente valores, datas, clientes, fornecedores ou causas.",
  "Sem pergunta: diga quanto entrou, quanto saiu e o resultado; compare com o período anterior quando houver; diga quanto separar para o lucro e para a reserva pela regra do CFO; termine com uma recomendação prática.",
  "Com pergunta: responda primeiro a pergunta, com os números. Se os números do pedido não bastam, diga isso em uma frase e diga onde olhar no Financeiro do JOE.",
  "Fale só do caixa da empresa: nada de conselho jurídico, contábil, tributário ou de investimento.",
].join("\n");

const reaisInteiros = (c: number): string => reais(Math.round(c / 100) * 100).replace(/,00$/, "");

export function montarPedidoDoBriefing(o: { empresa: string; painel: Painel; pergunta: string | null }): string {
  const pn = o.painel, p = pn.periodo, k = pn.kpis, T = pn.totais, pd = pn.pendentes;
  const R = reais, V = (v: number | null) => variacaoEmTexto(v);
  const linhas = [
    `Empresa: ${o.empresa || "—"}`,
    `Período: ${descreverPeriodo(p)}. Período anterior para comparar: ${p.anterior.nome} (${dataBr(p.anterior.de)} a ${dataBr(p.anterior.ate)}).`,
    pn.regime === "previsao"
      ? "Regime de PREVISÃO: soma o que foi pago e recebido e o que ainda está a receber e a pagar com vencimento no período (diga que são valores previstos)."
      : "Regime de caixa: só o que foi pago e recebido.",
    `${pn.regime === "previsao" ? "Entradas previstas" : "Entrou"}: ${R(T.entradas)} em ${T.receitas_n} ${pn.regime === "previsao" ? "lançamento(s) de receita" : "recebimento(s)"}. Anterior: ${R(k.faturamento.anterior)} (variação ${V(k.faturamento.variacao_pontos)}).`,
    `${pn.regime === "previsao" ? "Saídas previstas" : "Saiu"}: ${R(T.saidas)} — repasses a parceiros ${R(T.repasses)}, taxas bancárias ${R(T.taxas)}, despesas ${R(T.despesas)}. Anterior: ${R(k.saidas.anterior)} (variação ${V(k.saidas.variacao_pontos)}).`,
    `${pn.regime === "previsao" ? "Resultado previsto" : "Resultado"}: ${R(T.resultado)}${T.margem_pontos !== null ? ` (margem ${porcento(T.margem_pontos)})` : ""}. Anterior: ${R(k.resultado.anterior)}.`,
    `Pendentes com vencimento no período: a pagar ${R(pd.a_pagar)} (${pd.a_pagar_n}), a receber ${R(pd.a_receber)} (${pd.a_receber_n}); vencidos: ${pd.vencidos_n}.`,
    `Receita real (a bruta menos repasses e impostos separados), o que se divide nos pilares: ${R(pn.pilares.receita_real)}.`,
    `Pilares do CFO Virtual (meta de %, quanto separar, quanto já saiu): ${pn.pilares.itens.map((x) => `${x.nome} ${porcento(x.meta_pontos)}, separar ${R(x.planejado)}, saiu ${R(x.gasto)}`).join("; ")}.`,
    pn.categorias.length ? `Maiores despesas por categoria: ${pn.categorias.map((c) => `${c.categoria} ${R(c.centavos)}`).join("; ")}.` : "Nenhuma despesa paga no período.",
    `Consumo de IA no período: ${k.ia.valor} tokens (anterior: ${k.ia.anterior}).`,
    o.pergunta ? `Pergunta da pessoa, para responder: "${o.pergunta.replace(/"/g, "'")}"` : "Sem pergunta: faça o resumo do período.",
  ];
  return linhas.join("\n");
}

/** O texto da IA pronto para falar: sem markdown, sem listas e cortado numa frase inteira. */
export function limparFala(t: string, max = 700): string {
  let s = String(t ?? "").replace(/```[\s\S]*?```/g, " ").replace(/^\s*(?:[-•*]|\d+[.)])\s+/gm, "").replace(/[*_#`>|~]/g, "");
  s = s.replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  const corte = s.slice(0, max);
  const fim = Math.max(corte.lastIndexOf(". "), corte.lastIndexOf("! "), corte.lastIndexOf("? "));
  return fim > max / 2 ? corte.slice(0, fim + 1) : corte.replace(/\s+\S*$/, "") + "…";
}

// Com quem o período se compara, falado: "empatou com ___" e "acima ___".
const COMPARADO: Record<TipoDePeriodo, [string, string]> = {
  hoje: ["ontem", "de ontem"],
  semana: ["o mesmo trecho da semana passada", "do mesmo trecho da semana passada"],
  mes: ["o mesmo trecho do mês passado", "do mesmo trecho do mês passado"],
  ano: ["o mesmo trecho do ano passado", "do mesmo trecho do ano passado"],
  personalizado: ["o período anterior", "do período anterior"],
};
// Na previsão, a semana, o mês e o ano inteiros se comparam com os anteriores inteiros.
const COMPARADO_INTEIRO: Record<TipoDePeriodo, [string, string]> = {
  ...COMPARADO, semana: ["a semana passada", "da semana passada"], mes: ["o mês passado", "do mês passado"], ano: ["o ano passado", "do ano passado"],
};
/** O resumo sem IA (grátis), só com as contas do período: o que a tela fala quando a IA não está disponível. */
export function resumoPorRegras(pn: Painel): string {
  const p = pn.periodo, T = pn.totais, k = pn.kpis, R = reaisInteiros;
  const ateHoje = p.inteiro ? "" : ", até hoje";
  const quando = p.tipo === "hoje" ? "Hoje" : p.tipo === "semana" ? "Nesta semana" : p.tipo === "mes" ? `Em ${nomeDoMes(mesDe(p.de)).replace(/ de \d+$/, "")}${ateHoje}`
    : p.tipo === "ano" ? `Em ${p.de.slice(0, 4)}${ateHoje}` : p.de === p.ate ? `Em ${dataBr(p.de)}` : `De ${dataBr(p.de)} a ${dataBr(p.ate)}`;
  if (!T.receitas_n && !T.repasses_n && !T.despesas_n) {
    const pend = pn.pendentes.a_pagar_n + pn.pendentes.a_receber_n;
    return `${quando}, nada foi pago nem recebido${pn.regime === "previsao" ? " e nada vence" : ""}.${pend ? ` Há ${pend} conta${pend === 1 ? "" : "s"} pendente${pend === 1 ? "" : "s"} com vencimento no período.` : ""} Confirme os recebimentos e as despesas no Financeiro para eu montar o resumo.`;
  }
  const frases = [pn.regime === "previsao"
    ? `${quando}, contando o que vence no período, entram ${R(T.entradas)} e saem ${R(T.saidas)}: o resultado previsto é de ${R(T.resultado)}.`
    : `${quando}, entraram ${R(T.entradas)} e saíram ${R(T.saidas)}: o resultado foi de ${R(T.resultado)}.`];
  const f = k.faturamento.variacao_pontos, [com, de] = p.inteiro ? COMPARADO_INTEIRO[p.tipo] : COMPARADO[p.tipo];
  if (f !== null && k.faturamento.anterior > 0) {
    frases.push(Math.abs(f) < 50 ? `O faturamento empatou com ${com}.` : `O faturamento ficou ${Math.round(Math.abs(f) / 100)}% ${f > 0 ? "acima" : "abaixo"} ${de}.`);
  }
  const lucro = pn.pilares.itens.find((x) => x.chave === "lucro")!, reserva = pn.pilares.itens.find((x) => x.chave === "reserva")!;
  if (pn.pilares.receita_real > 0) frases.push(`Pela regra do CFO, separe ${R(lucro.planejado)} para o lucro e ${R(reserva.planejado)} para a reserva.`);
  if (T.resultado < 0) frases.push("O caixa do período ficou negativo: segure as despesas que não são essenciais.");
  else if (pn.categorias[0]) frases.push(`O maior gasto foi ${pn.categorias[0].categoria}, com ${R(pn.categorias[0].centavos)}.`);
  return frases.slice(0, 4).join(" ");
}
