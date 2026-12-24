import { test } from "node:test";
import assert from "node:assert/strict";
import { PADRAO_CFO, configDoBanco, destinoPadrao, dividir, lerAnaliseDoCfo, lerConfigCfo, montarCfo, montarPedidoDoCfo, type ConfigCfo } from "./cfo-regras.ts";

test("a categoria de cada despesa vai para o pilar certo, e a escolha da empresa vale mais (melhorias-68)", () => {
  const casos: [string | null, string][] = [
    ["Marketing Digital", "crescimento"], ["Anúncios Meta", "crescimento"], ["Google Ads", "crescimento"], ["Feira do setor", "crescimento"],
    ["Pró-labore", "lucro"], ["Distribuição de lucros", "lucro"], ["Aplicação financeira", "reserva"], ["Reserva", "reserva"],
    ["DAS Simples", "impostos"], ["ISS", "impostos"], ["Hostinger", "operacao"], ["Salários", "operacao"], [null, "operacao"], ["Dassault", "operacao"],
  ];
  for (const [c, d] of casos) assert.equal(destinoPadrao(c), d, String(c));
  const cfg = configDoBanco({ categorias: { "hostinger": "crescimento", "lixo": "nada" } });
  assert.deepEqual(cfg.categorias, { hostinger: "crescimento" });
});

test("dividir a receita pelas metas não perde nem inventa centavo (melhorias-68)", () => {
  assert.deepEqual(dividir(10_001, PADRAO_CFO.metas), { lucro: 1500, reserva: 1000, operacao: 5501, crescimento: 2000 });
  for (const total of [0, 1, 3, 99_999, 123_456_789, 999_999_999_999]) {
    const d = dividir(total, { lucro: 3333, reserva: 3333, operacao: 3334, crescimento: 0 });
    assert.equal(d.lucro + d.reserva + d.operacao + d.crescimento, total, String(total));
  }
  assert.deepEqual(dividir(-500, PADRAO_CFO.metas), { lucro: 0, reserva: 0, operacao: 0, crescimento: 0 });
});

test("ler as metas da tela: somam 100%, os limites e só o que muda o padrão da categoria (melhorias-68)", () => {
  const base = { metas: { lucro: "15,5", reserva: "10", operacao: "54,5", crescimento: 20 }, impostos: "6", reserva_meses: 6, reserva_atual: "12.000,00", custo_fixo: "", excedente: "lucro",
    categorias: { "Hostinger ": "crescimento", "Google Ads": "crescimento" } };
  const ok = lerConfigCfo(base);
  assert.ok(ok.ok);
  assert.deepEqual(ok.ok && ok.valor, { metas: { lucro: 1550, reserva: 1000, operacao: 5450, crescimento: 2000 }, impostos: 600, reservaMeses: 6, reservaAtual: 1_200_000, custoFixo: null, excedente: "lucro", categorias: { hostinger: "crescimento" } });
  const erro = (b: object) => { const r = lerConfigCfo({ ...base, ...b }); return r.ok ? "" : r.erro; };
  assert.equal(erro({ metas: { lucro: 15, reserva: 10, operacao: 54, crescimento: 20 } }), "As quatro metas somam 99%; precisam somar 100%.");
  assert.match(erro({ metas: { lucro: 15, reserva: 10, operacao: 55 } }), /meta de Crescimento e marketing/);
  assert.match(erro({ impostos: "60" }), /Os impostos vão de 0% a 50%/);
  assert.match(erro({ reserva_meses: 0 }), /de 1 a 24 meses/);
  assert.match(erro({ categorias: { Aluguel: "festa" } }), /"Aluguel" tem um destino que não existe/);
  assert.deepEqual(configDoBanco({ metas: { lucro: 9000, reserva: 9000, operacao: 0, crescimento: 0 }, reservaMeses: 99 }).metas, PADRAO_CFO.metas);
  assert.equal(configDoBanco(null).reservaMeses, 6);
});

const cfg = (x: Partial<ConfigCfo> = {}): ConfigCfo => ({ ...PADRAO_CFO, ...x });
const dados = (x: object = {}) => ({
  mes: "2026-11", anteriores: ["2026-08", "2026-09", "2026-10"], bruta: 2_000_000, brutaN: 4, repasses: 200_000, receberVencido: { centavos: 0, n: 0 },
  despesas: [
    { ym: "2026-11", categoria: "Hostinger", centavos: 50_000, n: 1 }, { ym: "2026-11", categoria: "Salários", centavos: 900_000, n: 3 },
    { ym: "2026-11", categoria: "Google Ads", centavos: 100_000, n: 2 }, { ym: "2026-11", categoria: "Pró-labore", centavos: 300_000, n: 1 },
    { ym: "2026-11", categoria: "DAS", centavos: 130_000, n: 1 },
    { ym: "2026-08", categoria: "Salários", centavos: 800_000, n: 1 }, { ym: "2026-10", categoria: "Salários", centavos: 1_000_000, n: 1 },
    { ym: "2026-10", categoria: "Google Ads", centavos: 999_999, n: 1 },
  ],
  ...x,
});

test("o mês: receita real, metas, a reserva até o teto (o excedente vai para o crescimento) e o diagnóstico (melhorias-68)", () => {
  const c = montarCfo(dados(), cfg({ impostos: 600, reservaAtual: 5_300_000 }));
  assert.deepEqual(c.receita, { bruta: 2_000_000, n: 4, repasses: 200_000, impostos: 120_000, real: 1_680_000 });
  const p = Object.fromEntries(c.pilares.map((x) => [x.chave, [x.meta_centavos, x.real_centavos, x.situacao]]));
  assert.deepEqual(p, { lucro: [252_000, 300_000, "acima"], reserva: [100_000, 0, "abaixo"], operacao: [924_000, 950_000, "acima"], crescimento: [404_000, 100_000, "abaixo"] });
  assert.deepEqual([c.reserva.custo_fixo, c.reserva.teto, c.reserva.falta, c.reserva.excedente, c.reserva.meses_para_teto, c.reserva.completa], [900_000, 5_400_000, 100_000, 68_000, 1, false]);
  assert.deepEqual(c.impostos, { separado: 120_000, pago: 130_000 });
  assert.equal(c.resultado, 320_000);
  assert.deepEqual(c.diagnosticos.map((d) => [d.nivel, d.pilar]), [["atencao", "operacao"], ["atencao", "lucro"], ["atencao", "crescimento"], ["bom", "reserva"]]);
  assert.equal(c.diagnosticos[0].titulo, "A operação passou da meta em R$ 260,00");
  assert.equal(c.diagnosticos[0].acao, "Revise as maiores despesas da operação: Salários (R$ 9.000,00), Hostinger (R$ 500,00).");
  assert.match(c.diagnosticos[3].texto, /^R\$ 53\.000,00 de R\$ 54\.000,00 \(6 meses de custo fixo\)\. No ritmo deste mês, completa em 1 mês\.$/);
  // Sem impostos separados, o DAS é custo da operação, e o diagnóstico pede o percentual.
  const sem = montarCfo(dados(), cfg());
  assert.equal(sem.receita.real, 1_800_000);
  assert.equal(sem.pilares.find((x) => x.chave === "operacao")?.real_centavos, 1_080_000);
  assert.ok(sem.diagnosticos.some((d) => d.titulo === "Os impostos estão saindo da operação"));
  assert.match(montarPedidoDoCfo("novembro de 2026", "Acme", c), /RECEITA REAL \(a que se divide\): R\$ 16\.800,00/);
});

test("os casos de borda: sem receita, no vermelho, a reserva completa (para o lucro) e a análise da IA (melhorias-68)", () => {
  const vazio = montarCfo(dados({ bruta: 0, brutaN: 0, repasses: 0, receberVencido: { centavos: 50_000, n: 2 } }), cfg());
  assert.deepEqual(vazio.diagnosticos.map((d) => d.titulo), ["Nenhum recebimento confirmado neste mês"]);
  assert.match(vazio.diagnosticos[0].acao, /cobre os R\$ 500,00 a receber já vencidos \(2 contas\)/);
  const vermelho = montarCfo(dados({ bruta: 1_000_000 }), cfg());
  assert.equal(vermelho.diagnosticos[0].nivel, "critico");
  assert.equal(vermelho.diagnosticos[0].titulo, "O mês fechou no vermelho: R$ 6.800,00");
  const cheia = montarCfo(dados(), cfg({ reservaAtual: 9_000_000, excedente: "lucro", custoFixo: 1_000_000, reservaMeses: 3 }));
  assert.deepEqual([cheia.reserva.completa, cheia.reserva.teto, cheia.reserva.excedente], [true, 3_000_000, 180_000]);
  assert.equal(cheia.pilares.find((x) => x.chave === "lucro")?.meta_centavos, 270_000 + 180_000);
  const semFixo = montarCfo(dados({ despesas: [] }), cfg());
  assert.equal(semFixo.reserva.teto, null);
  assert.ok(semFixo.diagnosticos.some((d) => d.titulo === "Falta o custo fixo para calcular o teto da reserva"));
  const a = lerAnaliseDoCfo('```json\n{"resumo":"**Mês** bom.","prioridades":["# Cortar custos","",3],"plano":[{"acao":"Cobrar","prazo":"esta semana"},"Rever"],"alerta":""}\n```');
  assert.deepEqual(a, { resumo: "Mês bom.", prioridades: ["Cortar custos", "3"], plano: [{ acao: "Cobrar", prazo: "esta semana" }, { acao: "Rever", prazo: "" }], alerta: "" });
  assert.equal(lerAnaliseDoCfo("não é json"), null);
  assert.equal(lerAnaliseDoCfo('{"resumo":""}'), null);
});
