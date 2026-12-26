import { test } from "node:test";
import assert from "node:assert/strict";
import { limitesDeIa, vereditoDeIa, recadoDoLimite, temIaPropria, LIMITE_IA_PADRAO } from "./ia-limite-regras.ts";

test("os limites da IA do JOE por plano em conversas: 30, 30, 500, 1.500 e 3.000 por mês (a variável muda; valor torto volta ao padrão)", () => {
  // melhorias-54: desceram um degrau com as funcionalidades.
  // Issue #17: Essential ("pro") 500, Pro ("business") 1.500, Scale ("ultra") 3.000 conversas por mês.
  // Reformulação PME (#17): Standard sem IA; Essential 300, Pro 1.000, Scale 2.500.
  assert.deepEqual(limitesDeIa(undefined), { free: 0, standard: 0, pro: 300, business: 1000, ultra: 2500 });
  assert.deepEqual(limitesDeIa("10, 100,0"), { free: 10, standard: 100, pro: 0, business: 1000, ultra: 2500 });
  assert.deepEqual(limitesDeIa("10,abc,5"), { ...LIMITE_IA_PADRAO });
  assert.deepEqual(limitesDeIa("1,2"), { ...LIMITE_IA_PADRAO });
});

test("o veredito: quanto usou, quanto resta e se acabou; o recado diz o que fazer", () => {
  const v = vereditoDeIa("pro", 299, limitesDeIa(undefined));
  assert.deepEqual(v, { plano: "pro", nomeDoPlano: "Essential", usado: 299, limite: 300, restante: 1, esgotado: false });
  const fim = vereditoDeIa("pro", 300, limitesDeIa(undefined));
  assert.equal(fim.esgotado, true);
  assert.equal(fim.restante, 0);
  assert.match(recadoDoLimite(fim), /300 conversas de IA do plano Essential/);
  assert.match(recadoDoLimite(fim), /pacote extra de conversas/);
  assert.match(recadoDoLimite(fim), /conecte a IA da sua empresa/);
  assert.equal(vereditoDeIa("free", 30, limitesDeIa(undefined)).esgotado, true);
});

test("IA própria: qualquer chave cadastrada pela empresa (espaço em branco não conta)", () => {
  assert.equal(temIaPropria(undefined), false);
  assert.equal(temIaPropria({ anthropic: "  ", openai: null }), false);
  assert.equal(temIaPropria({ anthropic: "sk-ant-x" }), true);
  assert.equal(temIaPropria({ openai: null, gemini: "AIza-x" }), true);
});
