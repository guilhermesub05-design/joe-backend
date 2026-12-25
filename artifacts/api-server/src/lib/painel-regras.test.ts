import { test } from "node:test";
import assert from "node:assert/strict";
import {
  resolverPeriodo, totaisDe, variacao, pilaresDoPeriodo, montarSerie, linhaDoExtrato, filtrarExtrato, csvDoPainel, montarPainel,
  limparFala, lerPergunta, resumoPorRegras, montarPedidoDoBriefing, descreverPeriodo, lerFiltro, SOMAS_ZERADAS,
  type Somas, type LancamentoDoPainel, type DadosDoPainel, type Periodo,
} from "./painel-regras.ts";
import { montarRelatorio, type LancamentoDoRelatorio } from "./relatorios-regras.ts";
import { PADRAO_CFO, configDoBanco, montarCfo } from "./cfo-regras.ts";

const per = (q: Record<string, unknown>, hoje: string): Periodo => {
  const r = resolverPeriodo(q, hoje);
  assert.ok(r.ok, r.ok ? "" : r.erro);
  return r.valor;
};

test("os filtros rápidos viram datas, e o anterior é o mesmo trecho do período de antes (melhorias-71)", () => {
  // 15/11/2026 é um domingo.
  const h = per({ periodo: "hoje" }, "2026-11-15");
  assert.deepEqual([h.de, h.ate, h.agrupar, h.anterior.de, h.anterior.ate, h.anterior.nome], ["2026-11-15", "2026-11-15", "hora", "2026-11-14", "2026-11-14", "ontem"]);
  const s = per({ periodo: "semana" }, "2026-11-15");
  assert.deepEqual([s.de, s.ate, s.dias, s.agrupar, s.anterior.de, s.anterior.ate, s.rotulo], ["2026-11-09", "2026-11-15", 7, "dia", "2026-11-02", "2026-11-08", "09/11 a 15/11"]);
  const seg = per({ periodo: "semana" }, "2026-11-16");
  assert.deepEqual([seg.de, seg.ate, seg.anterior.de, seg.anterior.ate], ["2026-11-16", "2026-11-16", "2026-11-09", "2026-11-09"]);
  const m = per({}, "2026-03-31"); // sem período: o mês
  assert.deepEqual([m.tipo, m.de, m.ate, m.anterior.de, m.anterior.ate], ["mes", "2026-03-01", "2026-03-31", "2026-02-01", "2026-02-28"]);
  const a = per({ periodo: "ano" }, "2028-02-29");
  assert.deepEqual([a.de, a.ate, a.agrupar, a.anterior.de, a.anterior.ate], ["2028-01-01", "2028-02-29", "mes", "2027-01-01", "2027-02-28"]);
  const p = per({ periodo: "personalizado", de: "01/10/2026", ate: "2026-10-31" }, "2026-11-15");
  assert.deepEqual([p.de, p.ate, p.dias, p.agrupar, p.anterior.de, p.anterior.ate], ["2026-10-01", "2026-10-31", 31, "dia", "2026-08-31", "2026-09-30"]);
  assert.equal(per({ periodo: "personalizado", de: "2026-10-01", ate: "2026-10-01" }, "2026-11-15").agrupar, "hora");
  assert.equal(per({ periodo: "personalizado", de: "2026-01-01", ate: "2026-03-04" }, "2026-11-15").agrupar, "mes");
  assert.equal(per({ periodo: "personalizado", de: "2025-12-20", ate: "2026-01-10" }, "2026-11-15").rotulo, "20/12/2025 a 10/01");
  for (const [q, msg] of [
    [{ periodo: "trimestre" }, /Período inválido/],
    [{ periodo: "personalizado" }, /data inicial e a data final/],
    [{ periodo: "personalizado", de: "2026-10-10", ate: "2026-10-01" }, /vem depois/],
    [{ periodo: "personalizado", de: "2020-01-01", ate: "2026-01-01" }, /até 3 anos/],
    [{ periodo: "personalizado", de: "31/02/2026", ate: "2026-03-01" }, /Data inicial inválida/],
  ] as const) {
    const r = resolverPeriodo(q, "2026-11-15");
    assert.ok(!r.ok && msg.test(r.erro), JSON.stringify(q));
  }
  assert.equal(descreverPeriodo(m), "março de 2026, de 01/03/2026 a 31/03/2026");
});

// Os lançamentos de um mês, para conferir as contas com a DRE e com o CFO Virtual.
const L = (id: number, tipo: "receita" | "despesa", origem: "manual" | "split", valor: number, taxa: number, categoria: string | null, data: string): LancamentoDoRelatorio => ({
  id, tipo, origem, descricao: `L${id}`, categoria, valor, taxa, taxaQuem: null, vencimento: data, status: "liquidado", liquidadoEm: data,
  liquidadoPorNome: "Rita", recebedorId: null, recebedorNome: null,
});
const MES = [
  L(1, "receita", "manual", 800_000, 0, "Vendas", "2026-10-03"), L(2, "receita", "manual", 200_000, 0, "Serviços", "2026-10-20"),
  L(3, "despesa", "split", 100_000, 1_000, null, "2026-10-05"), L(4, "despesa", "manual", 50_000, 350, "Hostinger", "2026-10-06"),
  L(5, "despesa", "manual", 30_000, 0, "Google Ads", "2026-10-07"), L(6, "despesa", "manual", 100_000, 0, "Pró-labore", "2026-10-10"),
  L(7, "despesa", "manual", 20_000, 0, "DAS Simples", "2026-10-15"),
];
const somasDe = (ls: readonly LancamentoDoRelatorio[]): Somas => {
  const r = ls.filter((l) => l.tipo === "receita"), sp = ls.filter((l) => l.tipo === "despesa" && l.origem === "split"), d = ls.filter((l) => l.tipo === "despesa" && l.origem !== "split");
  const s = (xs: LancamentoDoRelatorio[], f: (l: LancamentoDoRelatorio) => number) => xs.reduce((t, l) => t + f(l), 0);
  return { bruta: s(r, (l) => l.valor), brutaN: r.length, repasses: s(sp, (l) => l.valor), repassesN: sp.length, repassesTaxa: s(sp, (l) => l.taxa),
    taxas: s([...sp, ...d], (l) => l.taxa), despesas: s(d, (l) => l.valor), despesasN: d.length };
};
const categoriasDe = (ls: readonly LancamentoDoRelatorio[]) => ls.filter((l) => l.tipo === "despesa" && l.origem !== "split").map((l) => ({ categoria: l.categoria, centavos: l.valor + l.taxa, n: 1 }));

test("as contas do período são as da DRE: o mesmo resultado, margem, repasses e taxas", () => {
  const dre = montarRelatorio({ mes: "2026-10", hoje: "2026-11-15", doMes: MES, repassesEmAberto: [], inicial: null, movimentoAntes: 0 }).dre;
  const t = totaisDe(somasDe(MES));
  assert.deepEqual([t.receita_bruta, t.repasses, t.taxas, t.despesas, t.resultado, t.margem_pontos], [dre.receita_bruta, dre.repasses, dre.taxas, dre.despesas, dre.resultado, dre.margem_pontos]);
  assert.equal(t.saidas, 301_350);
  assert.equal(t.entradas - t.saidas, t.resultado);
  assert.deepEqual(totaisDe(SOMAS_ZERADAS).margem_pontos, null);
});

test("a variação contra o anterior, em pontos-base", () => {
  assert.equal(variacao(150, 100), 5000);
  assert.equal(variacao(50, 100), -5000);
  assert.equal(variacao(0, 0), 0);
  assert.equal(variacao(10, 0), null);
  assert.equal(variacao(50, -100), 15000);
});

test("os pilares do período: a receita real dividida pelas metas do CFO, igual ao CFO Virtual do mês", () => {
  const s = somasDe(MES), cats = categoriasDe(MES);
  const p = pilaresDoPeriodo(s, cats, PADRAO_CFO);
  assert.equal(p.receita_real, 899_000);
  const por = Object.fromEntries(p.itens.map((x) => [x.chave, x]));
  assert.deepEqual([por.lucro.planejado, por.reserva.planejado, por.operacao.planejado, por.crescimento.planejado], [134_850, 89_900, 494_450, 179_800]);
  assert.equal(p.itens.reduce((t, x) => t + x.planejado, 0), 899_000);
  // Sem impostos separados, o DAS conta na operação (como no CFO Virtual).
  assert.deepEqual([por.lucro.gasto, por.operacao.gasto, por.crescimento.gasto, por.reserva.gasto], [100_000, 70_350, 30_000, 0]);
  const cfo = montarCfo({ mes: "2026-10", anteriores: [], bruta: s.bruta, brutaN: s.brutaN, repasses: s.repasses + s.repassesTaxa,
    despesas: cats.map((c) => ({ ym: "2026-10", categoria: c.categoria, centavos: c.centavos, n: 1 })), receberVencido: { centavos: 0, n: 0 } }, PADRAO_CFO);
  for (const x of cfo.pilares) { assert.equal(por[x.chave].planejado, x.meta_centavos, x.chave); assert.equal(por[x.chave].gasto, x.real_centavos, x.chave); }
  // Com 6% de impostos separados: sai da receita real, e o DAS vai para os impostos.
  const comImpostos = pilaresDoPeriodo(s, cats, configDoBanco({ ...PADRAO_CFO, impostos: 600 }));
  assert.deepEqual([comImpostos.impostos_separados, comImpostos.receita_real, comImpostos.impostos_pagos], [60_000, 839_000, 20_000]);
});

test("o gráfico: por hora (com 'Sem hora' só quando precisa), por dia e por mês, com os vazios em zero", () => {
  const h = montarSerie(per({ periodo: "hoje" }, "2026-11-15"), [{ k: 9, entradas: 100, saidas: 0 }, { k: 14, entradas: 0, saidas: 40 }]);
  assert.equal(h.length, 24);
  assert.deepEqual(h[9], { chave: "9", rotulo: "09h", entradas: 100, saidas: 0 });
  assert.equal(h[14]!.saidas, 40);
  assert.equal(montarSerie(per({ periodo: "hoje" }, "2026-11-15"), [{ k: -1, entradas: 5, saidas: 0 }]).at(-1)!.rotulo, "Sem hora");
  const s = montarSerie(per({ periodo: "semana" }, "2026-11-15"), [{ k: "2026-11-10", entradas: 7, saidas: 3 }]);
  assert.deepEqual(s.map((x) => x.rotulo), ["seg 09", "ter 10", "qua 11", "qui 12", "sex 13", "sáb 14", "dom 15"]);
  assert.deepEqual([s[1]!.entradas, s[1]!.saidas, s[0]!.entradas], [7, 3, 0]);
  const a = montarSerie(per({ periodo: "ano" }, "2026-11-15"), [{ k: "2026-02", entradas: 1, saidas: 2 }]);
  assert.deepEqual(a.map((x) => x.rotulo), ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov"]);
  const p = montarSerie(per({ periodo: "personalizado", de: "2025-11-01", ate: "2026-02-10" }, "2026-11-15"), []);
  assert.deepEqual(p.map((x) => x.rotulo), ["nov/25", "dez/25", "jan", "fev"]);
});

const LP = (o: Partial<LancamentoDoPainel>): LancamentoDoPainel => ({
  id: 1, tipo: "despesa", origem: "manual", descricao: "Servidor Hostinger", categoria: "Infraestrutura", valor: 150_000, taxa: 0,
  vencimento: "2026-11-10", status: "liquidado", liquidadoEm: "2026-11-10", por: "Rita", recebedor: null, ...o,
});

test("o extrato: situação, pilar e total com sinal; a busca ignora acento e acha pelo valor (melhorias-71)", () => {
  const cfg = PADRAO_CFO, hoje = "2026-11-15";
  const linhas = [
    LP({}),
    LP({ id: 2, tipo: "receita", descricao: "Crédito do cliente Ômega", categoria: "Vendas", valor: 300_000 }),
    LP({ id: 3, descricao: "Anúncios", categoria: "Tráfego pago", valor: 40_000, status: "pendente", liquidadoEm: null, vencimento: "2026-11-12" }),
    LP({ id: 4, descricao: "Repasse Ana", origem: "split", valor: 20_000, taxa: 200, recebedor: "Ana Souza" }),
    LP({ id: 5, tipo: "receita", descricao: "Parcela 2", categoria: null, valor: 10_000, status: "pendente", liquidadoEm: null, vencimento: "2026-11-20" }),
  ].map((l) => linhaDoExtrato(l, hoje, cfg));
  assert.deepEqual(linhas.map((l) => [l.situacao, l.pilar, l.total]), [
    ["pago", "operacao", -150_000], ["recebido", null, 300_000], ["vencido", "crescimento", -40_000], ["pago", "repasse", -20_200], ["a_receber", null, 10_000],
  ]);
  assert.equal(linhas[2]!.data, "2026-11-12");
  const ids = (b: string, s: "todos" | "liquidados" | "pendentes" = "todos") => filtrarExtrato(linhas, b, s).map((l) => l.id);
  assert.deepEqual(ids("credito omega"), [2]);
  assert.deepEqual(ids("TRAFEGO"), [3]);
  assert.deepEqual(ids("1.500"), [1]);
  assert.deepEqual(ids("1500,00"), [1]);
  assert.deepEqual(ids("ana repasse"), [4]);
  assert.deepEqual(ids("crescimento"), [3]);
  assert.deepEqual(ids("", "pendentes"), [3, 5]);
  assert.deepEqual(ids("", "liquidados"), [1, 2, 4]);
  assert.deepEqual(ids("vencido"), [3]);
  assert.deepEqual(lerFiltro({ busca: "  x ".repeat(40), situacao: "nada" }).situacao, "todos");
  assert.ok(lerFiltro({ busca: "a".repeat(200) }).busca.length === 80);
});

function painelDeTeste(o: Partial<DadosDoPainel> = {}) {
  const periodo = per({ periodo: "mes" }, "2026-10-31");
  return montarPainel({
    periodo, hoje: "2026-10-31", atual: somasDe(MES), anterior: { ...SOMAS_ZERADAS, bruta: 500_000, brutaN: 1 }, categorias: categoriasDe(MES),
    serie: [], ia: { tokens: 12_000, chamadas: 4, anterior: 6_000, recargas: 5_000, recargasN: 1 },
    pendentes: { aPagar: 40_000, aPagarN: 1, aReceber: 0, aReceberN: 0, vencidosN: 1 },
    lancamentos: [LP({ descricao: '=HYPERLINK("http://x")' })], truncado: false, ...o,
  }, PADRAO_CFO);
}

test("o painel: os quatro números com a variação, e o CSV para o contador com BOM, ; e sem fórmula", () => {
  const pn = painelDeTeste();
  assert.deepEqual([pn.kpis.faturamento.valor, pn.kpis.faturamento.variacao_pontos, pn.kpis.ia.variacao_pontos, pn.kpis.resultado.valor], [1_000_000, 10_000, 10_000, 698_650]);
  assert.equal(pn.kpis.resultado.lucro_planejado, 134_850);
  assert.equal(pn.kpis.saidas.operacao, 70_350);
  const csv = csvDoPainel(pn, pn.extrato, { empresa: "Empresa X", emitidoEm: new Date("2026-10-31T15:00:00Z"), emitidoPor: "Rita (Diretor)", codigo: "9F3A-0C21-7B44-E1D0", seloSeq: 7 }, { busca: "host", situacao: "todos" });
  assert.ok(csv.startsWith("﻿\"Relatório financeiro do período\";\"Empresa X\";\"Outubro de 2026, de 01/10/2026 a 31/10/2026\""));
  assert.match(csv, /"Código de verificação";"9F3A-0C21-7B44-E1D0"/);
  assert.match(csv, /"Filtro do extrato";"busca “host”"/);
  assert.match(csv, /"\(=\) Resultado";6986,50;5000,00;39,73\r\n/);
  assert.match(csv, /"Consumo de IA \(tokens\)";12000;6000;100,00\r\n/);
  assert.match(csv, /"Saídas no total";-3013,50;0,00;"novo"/);
  assert.match(csv, /"'=HYPERLINK\(""http:\/\/x""\)"/);
  assert.match(csv, /"Total do extrato";;;"1 lançamento\(s\)";;;;;;-1500,00\r\n$/);
  assert.ok(!/\n(?!$)/.test(csv.replace(/\r\n/g, "")), "só CRLF");
});

test("o resumo falado: o pedido leva os números e a pergunta; a fala sai limpa; sem IA, as contas falam", () => {
  const pn = painelDeTeste();
  const pedido = montarPedidoDoBriefing({ empresa: "Empresa X", painel: pn, pergunta: 'Quanto gastei com "anúncios"?' });
  assert.match(pedido, /Entrou: R\$ 10\.000,00 em 2 recebimento/);
  assert.match(pedido, /Lucro e retirada 15%, separar R\$ 1\.348,50/);
  assert.match(pedido, /Pergunta da pessoa, para responder: "Quanto gastei com 'anúncios'\?"/);
  assert.match(montarPedidoDoBriefing({ empresa: "", painel: pn, pergunta: null }), /Sem pergunta: faça o resumo do período\./);
  assert.equal(limparFala("**Resumo:**\n- Entrou R$ 10 mil.\n- Saiu R$ 3 mil.\n## Fim"), "Resumo: Entrou R$ 10 mil. Saiu R$ 3 mil. Fim");
  const longo = "Frase um tem palavras. ".repeat(60);
  const cortado = limparFala(longo, 100);
  assert.ok(cortado.length <= 100 && cortado.endsWith("."), cortado);
  assert.deepEqual(lerPergunta("   "), { ok: true, valor: null });
  assert.ok(!lerPergunta("x".repeat(301)).ok);
  const fala = resumoPorRegras(pn);
  assert.match(fala, /^Em outubro, até hoje, entraram R\$ 10\.000 e saíram R\$ 3\.014: o resultado foi de R\$ 6\.987\./);
  assert.match(fala, /O faturamento ficou 100% acima do mesmo trecho do mês passado\./);
  assert.match(fala, /separe R\$ 1\.349 para o lucro e R\$ 899 para a reserva\./);
  const vazio = painelDeTeste({ atual: SOMAS_ZERADAS, categorias: [] });
  assert.match(resumoPorRegras(vazio), /nada foi pago nem recebido\. Há 1 conta pendente com vencimento no período\./);
});

test("o regime: Caixa por padrão; Previsão muda as palavras do resumo e do pedido (melhorias-72)", async () => {
  const { lerRegime, descreverRegime } = await import("./painel-regras.ts");
  assert.equal(lerRegime(undefined), "caixa"); assert.equal(lerRegime("previsao"), "previsao"); assert.equal(lerRegime("qualquer"), "caixa");
  assert.match(descreverRegime("previsao"), /a receber e a pagar/);
  const pn = { ...painelDeTeste(), regime: "previsao" as const };
  assert.match(resumoPorRegras(pn), /contando o que vence no período, entram R\$ 10\.000 e saem R\$ 3\.014: o resultado previsto é de R\$ 6\.987\./);
  const pedido = montarPedidoDoBriefing({ empresa: "X", painel: pn, pergunta: null });
  assert.match(pedido, /Regime de PREVISÃO/);
  assert.match(pedido, /^Entradas previstas: R\$ 10\.000,00 em 2 lançamento\(s\) de receita/m);
  assert.match(csvDoPainel(pn, [], { empresa: "X", emitidoEm: new Date(), emitidoPor: "R", codigo: "C", seloSeq: 1 }, { busca: "", situacao: "todos" }), /"Regime";"Previsão: /);
});

test("previsão: a semana, o mês e o ano inteiros (o que ainda vence conta), contra os anteriores inteiros; Hoje e Personalizado iguais", () => {
  const prev = (q: Record<string, unknown>, hoje: string): Periodo => { const r = resolverPeriodo(q, hoje, "previsao"); assert.ok(r.ok); return r.valor; };
  const m = prev({ periodo: "mes" }, "2026-11-15");
  assert.deepEqual([m.de, m.ate, m.dias, m.agrupar, m.anterior.de, m.anterior.ate, m.inteiro], ["2026-11-01", "2026-11-30", 30, "dia", "2026-10-01", "2026-10-31", true]);
  const s = prev({ periodo: "semana" }, "2026-11-15"); // domingo: a semana de segunda 09 a domingo 15
  assert.deepEqual([s.de, s.ate, s.anterior.de, s.anterior.ate], ["2026-11-09", "2026-11-15", "2026-11-02", "2026-11-08"]);
  const s2 = prev({ periodo: "semana" }, "2026-11-11");
  assert.deepEqual([s2.de, s2.ate], ["2026-11-09", "2026-11-15"]);
  const a = prev({ periodo: "ano" }, "2024-02-29");
  assert.deepEqual([a.de, a.ate, a.agrupar, a.anterior.de, a.anterior.ate], ["2024-01-01", "2024-12-31", "mes", "2023-01-01", "2023-12-31"]);
  const fev = prev({ periodo: "mes" }, "2024-02-10");
  assert.deepEqual([fev.ate, fev.anterior.ate], ["2024-02-29", "2024-01-31"]);
  assert.deepEqual(prev({ periodo: "hoje" }, "2026-11-15"), per({ periodo: "hoje" }, "2026-11-15"));
  assert.deepEqual(prev({ periodo: "personalizado", de: "2024-06-01", ate: "2024-06-30" }, "2026-11-15"), per({ periodo: "personalizado", de: "2024-06-01", ate: "2024-06-30" }, "2026-11-15"));
  assert.equal(per({ periodo: "mes" }, "2026-11-15").ate, "2026-11-15"); // no caixa, até hoje
  assert.equal(per({ periodo: "mes" }, "2026-11-15").inteiro, undefined);
  assert.equal(descreverPeriodo(m), "novembro de 2026, de 01/11/2026 a 30/11/2026");
});
