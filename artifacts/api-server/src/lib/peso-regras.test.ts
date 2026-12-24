import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  lerQuantidade, custoDoInsumo, contaDaFicha, custoDoPeso, precoDoPeso, lerFicha, lerPorcoes, fichaGuardada, porcoesGuardadas,
  embalagemDoPeso, textoDoPeso, type Ficha,
} from "./peso-regras.ts";
import { calcular } from "./precificacao-regras.ts";

describe("precificação por peso", () => {
  it("a quantidade: vírgula é decimal; ponto com 3 casas (sem zero na frente) é milhar", () => {
    assert.equal(lerQuantidade("0,6"), 600);
    assert.equal(lerQuantidade("2,500"), 2500);
    assert.equal(lerQuantidade("1,8"), 1800);
    assert.equal(lerQuantidade("1.500"), 1_500_000);
    assert.equal(lerQuantidade("0.125"), 125);
    assert.equal(lerQuantidade("1.5"), 1500);
    assert.equal(lerQuantidade(0.6), 600);
    assert.equal(lerQuantidade("250"), 250_000);
    assert.equal(lerQuantidade("1.000,5"), 1_000_500);
    assert.equal(lerQuantidade("0"), null);
    assert.equal(lerQuantidade("abc"), null);
    assert.equal(lerQuantidade(""), null);
    assert.equal(lerQuantidade("1,2,3"), null);
  });

  it("o custo de cada insumo: o preço pago na proporção do que a receita usa (medidas convertidas)", () => {
    // 600 g de farinha de um saco de 5 kg a R$ 25,00 → R$ 3,00
    assert.equal(custoDoInsumo({ nome: "farinha", qtd: 600_000, unidade: "g", preco: 2500, qtdCompra: 5000, unidadeCompra: "kg" }), 300);
    // 4 ovos de uma cartela de 30 a R$ 27,00 → R$ 3,60
    assert.equal(custoDoInsumo({ nome: "ovos", qtd: 4000, unidade: "un", preco: 2700, qtdCompra: 30_000, unidadeCompra: "un" }), 360);
    // 200 ml de leite de uma caixa de 1 L a R$ 5,49 → R$ 1,10 (1,098 arredonda)
    assert.equal(custoDoInsumo({ nome: "leite", qtd: 200_000, unidade: "ml", preco: 549, qtdCompra: 1000, unidadeCompra: "l" }), 110);
  });

  it("a ficha: o custo da receita, o peso vendável com a perda e o custo por kg", () => {
    const f: Ficha = {
      insumos: [
        { nome: "farinha", qtd: 600_000, unidade: "g", preco: 2500, qtdCompra: 5000, unidadeCompra: "kg" },
        { nome: "ovos", qtd: 4000, unidade: "un", preco: 2700, qtdCompra: 30_000, unidadeCompra: "un" },
        { nome: "chocolate", qtd: 400, unidade: "kg", preco: 4500, qtdCompra: 1000, unidadeCompra: "kg" },
      ],
      rendimento: 2000, perda: 1000, // 2 kg, 10% de perda → 1,8 kg vendável
    };
    const c = contaDaFicha(f);
    assert.equal(c.custoReceita, 300 + 360 + 1800);
    assert.equal(c.pesoVendavel, 1800);
    assert.equal(c.custoKg, Math.round(2460 * 1000 / 1800)); // R$ 13,67/kg
    assert.deepEqual(c.insumos.map((i) => i.custo), [300, 360, 1800]);
    assert.equal(contaDaFicha({ ...f, rendimento: 0 }).custoKg, null, "sem rendimento, sem custo por kg");
  });

  it("a porção e o peso livre: o custo do peso mais a embalagem, e o preço pela mesma conta da Precificação", () => {
    assert.equal(custoDoPeso(1367, 250, 80), 342 + 80);
    const ent = { custo: 1367, frete: null, impostos: 600, comissao: 0, taxas: 300, freteSaida: 0, df: 1000, margem: 2000 };
    const p = precoDoPeso(ent, 500, 120);
    assert.equal(p.custoPeso, 684 + 120);
    assert.deepEqual({ preco: p.preco, ok: p.ok }, (({ preco, ok }) => ({ preco, ok }))(calcular({ ...ent, custo: 804 })));
    const kg = precoDoPeso(ent, 1000, 0);
    assert.equal(kg.preco, calcular(ent).preco, "1 kg sem embalagem = o preço por kg");
    // O frete de entrada por kg acompanha o peso.
    assert.equal(precoDoPeso({ ...ent, frete: 200 }, 500, 0).custoBruto, 684 + 100);
  });

  it("lê a ficha da tela, com os erros em português", () => {
    const ok = lerFicha({ insumos: [{ nome: "Farinha", qtd: "0,6", unidade: "kg", preco: "25,00", qtd_compra: "5", unidade_compra: "kg" }, { nome: "", qtd: "", preco: "" }], rendimento_kg: "1,8", perda_pct: "5" });
    assert.ok(ok.ok);
    if (ok.ok) assert.deepEqual(ok.ficha, { insumos: [{ nome: "Farinha", qtd: 600, unidade: "kg", preco: 2500, qtdCompra: 5000, unidadeCompra: "kg" }], rendimento: 1800, perda: 500 });
    const misturou = lerFicha({ insumos: [{ nome: "Leite", qtd: "200", unidade: "ml", preco: "5,49", qtd_compra: "1", unidade_compra: "kg" }], rendimento_kg: "1" });
    assert.ok(!misturou.ok && /mesmo tipo/.test(misturou.erro));
    const semRend = lerFicha({ insumos: [{ nome: "Sal", qtd: "10", unidade: "g", preco: "2", qtd_compra: "1", unidade_compra: "kg" }] });
    assert.ok(!semRend.ok && /rende/.test(semRend.erro));
    const perda = lerFicha({ insumos: [], perda_pct: "100" });
    assert.ok(!perda.ok);
  });

  it("lê as porções: gramas inteiros, embalagem em reais, sem repetir, em ordem", () => {
    const r = lerPorcoes([{ gramas: "1.000", embalagem: "1,60" }, { gramas: "250", embalagem: "0,80" }, { gramas: "", embalagem: "" }]);
    assert.ok(r.ok);
    if (r.ok) assert.deepEqual(r.porcoes, [{ gramas: 250, embalagem: 80 }, { gramas: 1000, embalagem: 160 }]);
    assert.ok(!lerPorcoes([{ gramas: "250" }, { gramas: 250 }]).ok);
    assert.ok(!lerPorcoes([{ gramas: "12,5" }]).ok);
  });

  it("a embalagem do peso livre: a da menor porção que comporta o peso", () => {
    const ps = [{ gramas: 250, embalagem: 80 }, { gramas: 500, embalagem: 100 }, { gramas: 1000, embalagem: 160 }];
    assert.equal(embalagemDoPeso(ps, 300), 100);
    assert.equal(embalagemDoPeso(ps, 250), 80);
    assert.equal(embalagemDoPeso(ps, 1500), 160);
    assert.equal(embalagemDoPeso([], 300), 0);
    assert.equal(textoDoPeso(1800), "1,8 kg");
    assert.equal(textoDoPeso(350), "350 g");
  });

  it("o que vem do banco é lido com desconfiança", () => {
    assert.deepEqual(fichaGuardada({ insumos: [{ nome: "x", qtd: 1, unidade: "g", preco: 1, qtdCompra: 1, unidadeCompra: "ml" }], rendimento: 10, perda: 99999 }), { insumos: [], rendimento: 10, perda: 0 });
    assert.equal(fichaGuardada(null), null);
    assert.deepEqual(porcoesGuardadas([{ gramas: 500, embalagem: 1 }, { gramas: -1, embalagem: 0 }, "x"]), [{ gramas: 500, embalagem: 1 }]);
  });
});
