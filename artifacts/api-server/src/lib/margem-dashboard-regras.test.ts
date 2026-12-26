import { test } from "node:test";
import assert from "node:assert/strict";
import { margemDoMes } from "./margem-dashboard-regras.ts";

const v = (produtoId: number | null, valor: number, custoUnitario: number | null, quantidade = 1, produtoNome = "P") =>
  ({ produtoId, produtoNome, quantidade, valor, custoUnitario });

test("margem bruta das vendas com custo: (vendido − custo × quantidade) ÷ vendido", () => {
  // R$ 100 vendidos de 2 un. a R$ 30 de custo + R$ 50 de 1 un. a R$ 20 → custo R$ 80, lucro R$ 70.
  const m = margemDoMes([v(1, 10000, 3000, 2), v(2, 5000, 2000)]);
  assert.equal(m.receita, 15000);
  assert.equal(m.custo, 8000);
  assert.equal(m.lucro, 7000);
  assert.equal(m.margem, 4667); // 46,67%
  assert.deepEqual(m.semCusto, []);
});

test("produto vendido sem custo fica fora da margem e volta no alerta, do que mais vendeu primeiro", () => {
  const m = margemDoMes([v(1, 10000, 6000), v(7, 3000, null, 1, "Corte"), v(8, 9000, 0, 1, "Barba"), v(7, 3000, null, 1, "Corte")]);
  assert.equal(m.margem, 4000);
  assert.equal(m.vendasComCusto, 1);
  assert.deepEqual(m.semCusto.map((s) => [s.nome, s.vendas, s.valor]), [["Barba", 1, 9000], ["Corte", 2, 6000]]);
});

test("sem nenhuma venda com custo, não há margem (o card não aparece)", () => {
  const m = margemDoMes([v(null, 5000, null), v(3, 2000, null)]);
  assert.equal(m.margem, null);
  assert.equal(m.vendasSemProduto, 1);
  assert.equal(m.semCusto.length, 1);
  assert.equal(margemDoMes([]).margem, null);
});

test("vender abaixo do custo dá margem negativa", () => {
  assert.equal(margemDoMes([v(1, 1000, 1500)]).margem, -5000);
});
