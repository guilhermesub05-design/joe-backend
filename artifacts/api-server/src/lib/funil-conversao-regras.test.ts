import { test } from "node:test";
import assert from "node:assert/strict";
import { conversaoPorEtapa, BASE_MINIMA } from "./funil-conversao-regras.ts";

const e = (count: number, o: { terminal?: boolean; ganho?: boolean } = {}) => ({ count, terminal: !!o.terminal, ganho: !!o.ganho });

test("nunca passa de 100%: mais negócios parados na etapa 2 do que na 1 (o caso dos 1517%)", () => {
  // Antes: 91/6 = 1517%. Agora: chegaram à 1 = 6+91+3 = 100; à 2 = 91+3 = 94 → 94%.
  const r = conversaoPorEtapa([e(6), e(91), e(3, { terminal: true, ganho: true }), e(10, { terminal: true })]);
  assert.deepEqual(r, [null, 94, null, null]);
  for (const v of r) assert.ok(v === null || (v >= 0 && v <= 100));
});

test("funil acumulado: cada etapa sobre a anterior, com os ganhos contando como quem passou por todas", () => {
  assert.deepEqual(conversaoPorEtapa([e(50), e(30), e(20), e(10, { terminal: true, ganho: true })]), [null, 54.5, 50, null]);
});

test("sem base (menos de 5 na anterior) fica sem número; perdido não entra na cadeia", () => {
  assert.deepEqual(conversaoPorEtapa([e(2), e(1), e(0, { terminal: true, ganho: true })]), [null, null, null]);
  assert.equal(BASE_MINIMA, 5);
  assert.deepEqual(conversaoPorEtapa([e(10), e(100, { terminal: true }), e(5)]), [null, null, 33.3]);
});
