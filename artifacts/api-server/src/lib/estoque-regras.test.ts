import { test } from "node:test";
import assert from "node:assert/strict";
import { cruzouMinimo, digitoConfere, lerBipagem, limparCodigo, quantidadeValida, saldoDepois } from "./estoque-regras.ts";

test("código: limpa, confere dígito de EAN-13/EAN-8/UPC e deixa o Code-128 sem conferência", () => {
  assert.equal(limparCodigo(" 7891000315507\r\n"), "7891000315507");
  assert.equal(digitoConfere("7891000315507"), true);
  assert.equal(digitoConfere("7891000315508"), false);
  assert.equal(digitoConfere("96385074"), true); // EAN-8
  assert.equal(digitoConfere("036000291452"), true); // UPC-A
  assert.equal(digitoConfere("ABC-123"), null);
  assert.equal(limparCodigo("12"), null);
});
test("bipagem com multiplicador: 3*código baixa 3", () => {
  assert.deepEqual(lerBipagem("3*7891000315507"), { quantidade: 3, codigo: "7891000315507" });
  assert.deepEqual(lerBipagem("2,5 x 7891000315507"), { quantidade: 2.5, codigo: "7891000315507" });
  assert.deepEqual(lerBipagem("7891000315507"), { quantidade: 1, codigo: "7891000315507" });
  assert.equal(quantidadeValida("0"), null); assert.equal(quantidadeValida("1,250"), 1.25);
});
test("saldo: bloqueia negativo se o produto não permite; ajuste vai ao contado; alerta só ao cruzar o mínimo", () => {
  assert.deepEqual(saldoDepois(5, "SAIDA_VENDA", 3, false), { ok: true, saldo: 2, delta: -3 });
  assert.equal(saldoDepois(2, "SAIDA_VENDA", 3, false).ok, false);
  assert.deepEqual(saldoDepois(2, "SAIDA_VENDA", 3, true), { ok: true, saldo: -1, delta: -3 });
  assert.deepEqual(saldoDepois(7, "AJUSTE", 0, false, 4), { ok: true, saldo: 4, delta: -3 });
  assert.equal(cruzouMinimo(5, 3, 3), true); assert.equal(cruzouMinimo(3, 2, 3), false); assert.equal(cruzouMinimo(5, 4, null), false);
});
