import { test } from "node:test";
import assert from "node:assert/strict";
import { mrrUnico } from "./mrr-regras.ts";

test("MRR de uma fonte só (#35): a Carteira manda; o número de Configurações só sem cliente; sem base, null", () => {
  const c = mrrUnico({ carteira: { clientes: 5, totalCentavos: 2058600 }, manual: 9999 });
  assert.deepEqual([c.valor, c.base, c.clientes], [20586, "carteira", 5]);
  assert.match(c.rotulo, /5 clientes ativos/);
  assert.equal(mrrUnico({ carteira: { clientes: 1, totalCentavos: 10000 }, manual: null }).rotulo, "Carteira: 1 cliente ativo");
  const m = mrrUnico({ carteira: { clientes: 0, totalCentavos: 0 }, manual: 1200 });
  assert.deepEqual([m.valor, m.base], [1200, "configuracoes"]);
  const z = mrrUnico({ carteira: { clientes: 0, totalCentavos: 0 }, manual: 0 });
  assert.deepEqual([z.valor, z.base], [null, null], "zero sem base é traço, não R$ 0 com selo verde");
});
