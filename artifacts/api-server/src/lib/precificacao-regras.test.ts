import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  impostosDaCategoria, chaveDaCategoria, lerCategoriasGuardadas, lerTaxasGuardadas, taxasOuTotal, lerTaxasDoPedido, taxaEfetiva, formaEfetiva, textoDasTaxas,
  impostosEfetivos,
  CEM, MAX_CENTAVOS, lerDecimal, lerCentavos, lerPontos, calcular, simular, statusDoProduto, comPadrao, somaDv,
  reais, porcento, quatroCasas, decimalDoBanco, lerPadrao, problemaDasEntradas, type Entradas,
} from "./precificacao-regras.ts";

const vazio: Entradas = { custo: null, frete: null, impostos: null, comissao: null, taxas: null, freteSaida: null, df: null, margem: null };
const e = (o: Partial<Entradas>): Entradas => ({ ...vazio, ...o });

test("o exemplo do quadro: custa R$ 70, vende por R$ 140 — markup de 100%, margem de 50%", () => {
  const c = calcular(e({ custo: 7000, df: 2000, impostos: 1000, margem: 2000 }));
  assert.equal(c.ok, true);
  assert.equal(c.soma, 5000);
  assert.equal(c.preco, 14000);
  assert.equal(c.multiplicador, 20000, "2,0000×");
  assert.equal(c.divisor, 5000, "0,5000");
  assert.equal(c.markupSobreCusto, 10000, "markup de 100% sobre o custo");
  assert.equal(c.partes?.custo.pontos, 5000, "o custo é 50% do preço: a margem bruta");
  assert.equal(c.lucro, 2800, "20% de R$ 140");
});

test("um caso real: custo + frete de entrada, DV em quatro partes, DF e margem", () => {
  // 100 + 10 = 110; DV = 6 + 5 + 2,5 + 1,5 = 15; DF 18,5; ML 10 → Σ 43,5
  const ent = e({ custo: 10000, frete: 1000, impostos: 600, comissao: 500, taxas: 250, freteSaida: 150, df: 1850, margem: 1000 });
  const c = calcular(ent);
  assert.equal(c.custoBruto, 11000);
  assert.equal(c.dv, 1500);
  assert.equal(c.soma, 4350);
  assert.equal(c.preco, 19469, "110 ÷ 0,565 = 194,690265… → R$ 194,69");
  assert.equal(c.multiplicador, 17699, "100 ÷ 56,5 = 1,769911… → 1,7699×");
  assert.equal(c.divisor, 5650);
  // As partes fecham o preço centavo a centavo.
  const p = c.partes!;
  assert.equal(p.custo.centavos + p.dv.centavos + p.df.centavos + p.lucro.centavos, c.preco);
  assert.equal(p.dv.centavos, 2920, "15% de 194,69 = 29,2035 → 29,20");
  assert.equal(p.df.centavos, 3602, "18,5% de 194,69 = 36,01765 → 36,02");
  assert.equal(c.lucro, 1947, "o que sobra limpo: 19,47 (10% de 194,69 = 19,469)");
  // As duas fórmulas do pedido dão o mesmo preço: custo × multiplicador = custo ÷ (1 − Σ/100).
  assert.equal(Math.round(11000 * 100 / (100 - 43.5)), c.preco);
});

test("a trava: DF + DV + ML em 100% ou mais não tem preço", () => {
  assert.equal(calcular(e({ custo: 100, df: 4000, impostos: 3000, margem: 3000 })).motivo, "soma_100");
  assert.equal(calcular(e({ custo: 100, df: 5000, impostos: 3000, margem: 3000 })).motivo, "soma_100");
  const quase = calcular(e({ custo: 100, df: 4000, impostos: 3000, margem: 2999 }));
  assert.equal(quase.ok, true, "99,99% ainda tem preço");
  assert.equal(quase.preco, 1000000, "R$ 1,00 ÷ 0,0001 = R$ 10.000,00");
  assert.match(problemaDasEntradas(e({ custo: 100, df: 4000, impostos: 3000, margem: 3000 }))!, /somam 100%: nenhum preço cobre isso/);
});

test("sem custo não há preço; e o preço que não cabe no banco também não", () => {
  assert.equal(calcular(e({ df: 1000, margem: 1000 })).motivo, "sem_custo");
  assert.equal(calcular(e({ custo: 0, frete: 0, margem: 1000 })).motivo, "sem_custo");
  assert.equal(calcular(e({ custo: 0, frete: 500, margem: 5000 })).preco, 1000, "só o frete também é custo");
  assert.equal(calcular(e({ custo: MAX_CENTAVOS, margem: 9000 })).motivo, "preco_alto");
});

test("o simulador reverso: a R$ 150 o produto dá prejuízo de R$ 7,50 (margem de -5%)", () => {
  const ent = e({ custo: 12000, impostos: 1000, comissao: 500, df: 1000, margem: 1000 }); // DV 15 + DF 10 = 25%
  const c = calcular(ent);
  assert.equal(c.preco, 18462, "120 ÷ 0,65 = 184,615… → R$ 184,62");
  const s = simular(ent, 15000, c);
  assert.equal(s.dv + s.df, 3750, "25% de R$ 150 saem em despesas");
  assert.equal(s.lucro, -750, "150 − 120 − 37,50 = -7,50");
  assert.equal(s.margem, -500, "-5%");
  assert.equal(s.prejuizo, true);
  assert.equal(s.equilibrio, 16000, "abaixo de R$ 160 cada venda tira dinheiro do caixa");
  assert.equal(s.diferenca, 15000 - 18462);
  assert.equal(simular(ent, 16000, c).lucro, 0);
  assert.equal(simular(ent, 15999, c).prejuizo, true);
  const acima = simular(ent, 20000, c);
  assert.equal(acima.prejuizo, false);
  assert.equal(acima.abaixoDoAlvo, false);
  assert.equal(simular(ent, 17000, c).abaixoDoAlvo, true, "lucro, mas abaixo dos 10% pretendidos");
  // DV + DF já em 100%: nenhum preço sai do prejuízo.
  assert.equal(simular(e({ custo: 100, impostos: 6000, df: 4000 }), 5000).equilibrio, null);
});

test("o ponto de equilíbrio é o menor centavo sem prejuízo, com os arredondamentos de cada parte", () => {
  for (const [custo, dv, df] of [[3333, 1234, 777], [1, 3333, 3333], [99999, 1, 1], [12345, 999, 4321], [7, 4999, 4999]] as const) {
    const ent = e({ custo, impostos: dv, df });
    const s = simular(ent, 0);
    assert.ok(s.equilibrio !== null);
    assert.ok(simular(ent, s.equilibrio!).lucro >= 0, `lucro ≥ 0 em ${s.equilibrio}`);
    assert.ok(s.equilibrio === 0 || simular(ent, s.equilibrio! - 1).lucro < 0, `prejuízo em ${s.equilibrio! - 1}`);
  }
});

test("arredondamento: meio centavo para cima, em BigInt (sem o erro do ponto flutuante)", () => {
  assert.equal(calcular(e({ custo: 5, margem: 6000 })).preco, 13, "0,05 ÷ 0,4 = 0,125 → 0,13");
  assert.equal(calcular(e({ custo: 1, margem: 5000 })).preco, 2);
  assert.equal(calcular(e({ custo: 10, impostos: 1000, df: 2000 })).preco, 14, "0,10 ÷ 0,7 = 0,142857 → 0,14");
  const grande = calcular(e({ custo: 123_456_789_012, impostos: 1234, df: 567, margem: 891 }));
  // 1.234.567.890,12 ÷ 0,7308 = 1.689.337.561,7405… → 1.689.337.561,74 (conta exata, em inteiros)
  assert.equal(grande.preco, 168_933_756_174);
  assert.equal(grande.partes!.custo.centavos + grande.partes!.dv.centavos + grande.partes!.df.centavos + grande.partes!.lucro.centavos, grande.preco);
});

test("ler o que a pessoa digita: moeda brasileira, ponto decimal, número, vazio e lixo", () => {
  assert.equal(lerCentavos("R$ 1.234,56"), 123456);
  assert.equal(lerCentavos("1234,56"), 123456);
  assert.equal(lerCentavos("1234.56"), 123456);
  assert.equal(lerCentavos("1.234"), 123400, "ponto com 3 casas é milhar");
  assert.equal(lerCentavos("1.234.567,8"), 123456780);
  assert.equal(lerCentavos("70"), 7000);
  assert.equal(lerCentavos(70.5), 7050);
  assert.equal(lerCentavos(1.005), 101, "o número 1.005 é lido como texto: 1,005 → 1,01 (sem o 1,00499… do float)");
  assert.equal(lerCentavos(0.1 + 0.2), 30);
  assert.equal(lerCentavos(""), null);
  assert.equal(lerCentavos("   "), null);
  assert.equal(lerCentavos(null), null);
  assert.ok(Number.isNaN(lerCentavos("abc")));
  assert.ok(Number.isNaN(lerCentavos("-5")), "negativo não vale");
  assert.ok(Number.isNaN(lerCentavos("1.2.3")));
  assert.ok(Number.isNaN(lerCentavos("10.000.000.000.000")), "acima do que o banco guarda");
  assert.equal(lerPontos("12,5"), 1250);
  assert.equal(lerPontos("6"), 600);
  assert.equal(lerPontos(18.75), 1875);
  assert.equal(lerPontos("100"), CEM);
  assert.ok(Number.isNaN(lerPontos("100,01")));
  assert.ok(Number.isNaN(lerPontos("-1")));
  assert.equal(lerDecimal("0,125", 2), 13, "grupo de milhar não começa em zero: é decimal");
  assert.equal(lerDecimal("0.125", 2), 13);
  assert.equal(lerCentavos("1,500"), 150000, "vírgula com 3 casas é milhar (exportação em inglês)");
  assert.equal(lerDecimal(",5", 2), 50);
});

test("o padrão da empresa preenche só o que o produto deixou vazio (a comissão é sempre do produto)", () => {
  const padrao = lerPadrao({ impostos: 600, taxas: 250, freteSaida: null, df: 1850, margem: 1000, lixo: 5, comissao: 900 });
  assert.deepEqual(padrao, { impostos: 600, taxas: 250, freteSaida: null, df: 1850, margem: 1000, regime: null, detalhe: null, taxasDetalhe: null, forma: null, categorias: null });
  const ef = comPadrao(e({ custo: 100, comissao: 500, margem: 2000 }), padrao);
  assert.equal(ef.impostos, 600);
  assert.equal(ef.margem, 2000, "o do produto vale mais que o padrão");
  assert.equal(ef.comissao, 500);
  assert.equal(somaDv(ef), 1350);
  assert.deepEqual(lerPadrao("lixo"), { impostos: null, taxas: null, freteSaida: null, df: null, margem: null, regime: null, detalhe: null, taxasDetalhe: null, forma: null, categorias: null });
  assert.deepEqual(lerPadrao({ impostos: 20000, df: -1, margem: 1.5 }), { impostos: null, taxas: null, freteSaida: null, df: null, margem: null, regime: null, detalhe: null, taxasDetalhe: null, forma: null, categorias: null });
});

test("como o produto está: sem custo, impossível, sem preço, prejuízo, abaixo da margem, na margem", () => {
  const ent = e({ custo: 12000, impostos: 1500, df: 1000, margem: 1000 });
  assert.equal(statusDoProduto(e({}), 1000).status, "sem_custo");
  assert.equal(statusDoProduto(e({ custo: 100, df: 9000, margem: 1000 }), 1000).status, "impossivel");
  assert.equal(statusDoProduto(ent, 0).status, "sem_preco");
  assert.equal(statusDoProduto(ent, 15000).status, "prejuizo");
  assert.equal(statusDoProduto(ent, 17000).status, "abaixo");
  assert.equal(statusDoProduto(ent, 18462).status, "ok");
});

test("escrever: reais, percentual, quatro casas e o decimal do banco", () => {
  assert.equal(reais(123456), "R$ 1.234,56");
  assert.equal(reais(-750), "-R$ 7,50");
  assert.equal(reais(5), "R$ 0,05");
  assert.equal(reais(999_999_999_999_999), "R$ 9.999.999.999.999,99");
  assert.equal(porcento(1250), "12,5%");
  assert.equal(porcento(1205), "12,05%");
  assert.equal(porcento(1200), "12%");
  assert.equal(porcento(-500), "-5%");
  assert.equal(porcento(123456), "1.234,56%");
  assert.equal(quatroCasas(17699), "1,7699");
  assert.equal(quatroCasas(5650), "0,5650");
  assert.equal(decimalDoBanco(7050), "70.50");
  assert.equal(decimalDoBanco(5), "0.05");
  assert.equal(decimalDoBanco(null), null);
  assert.match(problemaDasEntradas(e({ custo: Number.NaN }))!, /Custo de aquisição: informe um valor em reais/);
  assert.match(problemaDasEntradas(e({ df: Number.NaN }))!, /Despesas fixas \(DF\): informe um percentual de 0% a 100%/);
  assert.equal(problemaDasEntradas(e({ custo: 100, df: 1000 })), null);
});

describe("os impostos sobre a venda, um por um", () => {
  test("o regime decide os campos: Simples só DAS (e ST/DIFAL), Presumido com IRPJ e CSLL, Real sem eles, MEI só outros", async () => {
    const R = await import("./precificacao-regras.ts");
    assert.deepEqual(R.impostosDoRegime("simples"), ["das", "icms_st", "outros"]);
    assert.deepEqual(R.impostosDoRegime("presumido"), ["icms", "icms_st", "iss", "ipi", "pis", "cofins", "irpj", "csll", "cbs", "ibs", "outros"]);
    assert.ok(!R.impostosDoRegime("real").includes("irpj") && !R.impostosDoRegime("real").includes("csll"));
    assert.deepEqual(R.impostosDoRegime("mei"), ["outros"]);
    assert.equal(R.impostosDoRegime(null).length, 12);
  });
  test("o total: cada imposto do produto ou, vazio, do padrão; fora do regime não conta", async () => {
    const R = await import("./precificacao-regras.ts");
    const e = R.impostosEfetivos({ icms: 1800 }, { icms: 1700, pis: 65, cofins: 300, das: 600 }, "presumido");
    assert.equal(e.total, 2165, "ICMS 18 (do produto) + PIS 0,65 + Cofins 3 (do padrão); o DAS não é do Presumido");
    assert.deepEqual(e.linhas.filter((l) => l.pontos !== null).map((l) => [l.chave, l.pontos, l.doPadrao]), [["icms", 1800, false], ["pis", 65, true], ["cofins", 300, true]]);
    assert.equal(R.impostosEfetivos({ icms: 1800 }, null, "simples").total, null, "no Simples, o ICMS de antes fica de fora");
    assert.equal(R.impostosEfetivos(null, null, null).total, null);
    assert.equal(R.impostosEfetivos({ outros: 0 }, null, null).total, 0, "zero é um imposto informado (isento)");
  });
  test("lendo o que chega: junta, limpa com vazio, recusa percentual inválido e chave desconhecida", async () => {
    const R = await import("./precificacao-regras.ts");
    assert.deepEqual(R.lerImpostosDoPedido({ icms: "18", pis: "0,65", iss: "" }, { iss: 200, cofins: 300 }), { ok: true, valor: { icms: 1800, pis: 65, cofins: 300 } });
    assert.deepEqual(R.lerImpostosDoPedido(null, { icms: 1800 }), { ok: true, valor: null });
    assert.deepEqual(R.lerImpostosDoPedido({ icms: null }, { icms: 1800 }), { ok: true, valor: null });
    assert.deepEqual(R.lerImpostosDoPedido({ icms: "101" }, null), { ok: false, erro: "ICMS: informe um percentual de 0% a 100%." });
    assert.equal(R.lerImpostosDoPedido({ iof: "1" }, null).ok, false);
    assert.equal(R.lerImpostosDoPedido("18", null).ok, false);
  });
  test("o que vem de antes: o total único aparece como Outros impostos; o guardado só aceita o que conhece", async () => {
    const R = await import("./precificacao-regras.ts");
    assert.deepEqual(R.detalheOuTotal(null, 600), { outros: 600 });
    assert.deepEqual(R.detalheOuTotal({ das: 600 }, 999), { das: 600 });
    assert.equal(R.detalheOuTotal(null, null), null);
    assert.deepEqual(R.lerImpostosGuardados({ icms: 1800, iof: 5, pis: 1.5, cofins: -1, cbs: 90 }), { icms: 1800, cbs: 90 });
    assert.equal(R.lerImpostosGuardados({}), null);
    assert.equal(R.textoDosImpostos({ pis: 65, icms: 1800 }), "ICMS 18% · PIS 0,65%");
    assert.deepEqual(R.impostosEmPct({ pis: 65, icms: 1800 }), { icms: 18, pis: 0.65 });
    assert.equal(R.somaDoDetalhe({ pis: 65, icms: 1800 }), 1865);
  });
  test("o padrão guardado traz o regime e o detalhe", async () => {
    const R = await import("./precificacao-regras.ts");
    const p = R.lerPadrao({ regime: "presumido", detalhe: { icms: 1800 }, df: 2000, impostos: 800 });
    assert.equal(p.regime, "presumido");
    assert.deepEqual(p.detalhe, { icms: 1800 });
    assert.equal(R.lerPadrao({ regime: "xyz" }).regime, null);
  });
});

describe("os impostos da categoria do produto", () => {
  test("o nome da categoria vale sem acento, sem maiúscula e sem espaço sobrando", () => {
    assert.equal(chaveDaCategoria("  Eletrônicos  "), "eletronicos");
    assert.equal(chaveDaCategoria("ELETRÔNICOS"), chaveDaCategoria("eletronicos"));
    assert.equal(chaveDaCategoria("Peças   e  Acessórios"), "pecas e acessorios");
    assert.equal(chaveDaCategoria("   "), null);
    assert.equal(chaveDaCategoria(null), null);
  });

  test("produto > categoria > padrão, imposto por imposto", () => {
    const cats = lerCategoriasGuardadas({ eletronicos: { nome: "Eletrônicos", impostos: { icms: 1800, pis: 65 } } });
    const daCat = impostosDaCategoria(cats, "eletrônicos ");
    assert.deepEqual(daCat, { icms: 1800, pis: 65 });
    const r = impostosEfetivos({ icms: 1200 }, { icms: 800, pis: 100, cofins: 300 }, "presumido", daCat);
    const de = (k: string) => r.linhas.find((l) => l.chave === k)!;
    assert.deepEqual([de("icms").pontos, de("icms").origem], [1200, "produto"]);
    assert.deepEqual([de("pis").pontos, de("pis").origem], [65, "categoria"]);
    assert.deepEqual([de("cofins").pontos, de("cofins").origem, de("cofins").doPadrao], [300, "padrao", true]);
    assert.equal(r.total, 1200 + 65 + 300);
    assert.equal(impostosDaCategoria(cats, "Outra"), null);
  });

  test("categoria guardada com chave que não confere, sem nome ou sem imposto é descartada", () => {
    assert.equal(lerCategoriasGuardadas({ x: { nome: "Eletrônicos", impostos: { icms: 1800 } } }), null);
    assert.equal(lerCategoriasGuardadas({ eletronicos: { nome: "Eletrônicos", impostos: {} } }), null);
    assert.equal(lerCategoriasGuardadas("lixo"), null);
  });
});

describe("as taxas da adquirente por forma de pagamento", () => {
  test("a taxa única de antes vira a do crédito", () => {
    assert.deepEqual(taxasOuTotal(null, 250), { credito: 250 });
    assert.deepEqual(taxasOuTotal({ pix: 99 }, 250), { pix: 99 });
    assert.equal(taxasOuTotal(null, null), null);
  });

  test("lê o pedido: soma ao que havia, vazio limpa, forma desconhecida e percentual errado recusam", () => {
    assert.deepEqual(lerTaxasDoPedido({ credito: "3,99", pix: "0,99" }, { debito: 199 }), { ok: true, valor: { debito: 199, credito: 399, pix: 99 } });
    assert.deepEqual(lerTaxasDoPedido({ debito: "" }, { debito: 199 }), { ok: true, valor: null });
    assert.equal(lerTaxasDoPedido({ boleto: "2" }, null).ok, false);
    assert.equal(lerTaxasDoPedido({ credito: "120" }, null).ok, false);
    assert.deepEqual(lerTaxasGuardadas({ credito: 399, pix: 1.5, boleto: 100 }), { credito: 399 });
  });

  test("a taxa da forma escolhida: do produto, senão do padrão; sem forma escolhida, crédito", () => {
    assert.equal(formaEfetiva(null, null), "credito");
    assert.equal(formaEfetiva(null, "pix"), "pix");
    assert.equal(formaEfetiva("debito", "pix"), "debito");
    assert.deepEqual(taxaEfetiva({ pix: 50 }, { credito: 399, pix: 99 }, "pix"), { pontos: 50, doPadrao: false });
    assert.deepEqual(taxaEfetiva({ pix: 50 }, { credito: 399, pix: 99 }, "credito"), { pontos: 399, doPadrao: true });
    assert.deepEqual(taxaEfetiva(null, null, "debito"), { pontos: null, doPadrao: false });
    assert.equal(textoDasTaxas({ credito: 399, pix: 99 }), "Crédito 3,99% · PIX 0,99%");
  });

  test("o preço muda com a forma: o mesmo produto no crédito e no PIX", () => {
    const base = e({ custo: 10000, impostos: 1000, df: 1000, margem: 1000 });
    const cred = calcular({ ...base, taxas: 399 }), pix = calcular({ ...base, taxas: 99 });
    assert.ok(cred.ok && pix.ok && cred.preco! > pix.preco!);
    assert.equal(cred.preco, 15149); // R$ 100 ÷ (1 − 0,3399): impostos 10% + crédito 3,99% + DF 10% + margem 10%
    assert.equal(pix.preco, 14491); // R$ 100 ÷ (1 − 0,3099): o PIX a 0,99%
  });
});
