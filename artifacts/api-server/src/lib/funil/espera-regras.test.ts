import { test } from "node:test";
import assert from "node:assert/strict";
import { esperaResposta } from "./espera-regras.ts";

const fluxo = (proximo: string) => ({
  nodes: [{ id: "t", type: "sendText", data: { texto: "Olá!" } }, { id: "p", type: proximo, data: {} }] as never[],
  edges: [{ id: "e", source: "t", target: "p", sourceHandle: "default" }],
});

test("o \"Olá!\" seguido do menu sai em seguida (o bloco sem escolha, como os de antes)", () => {
  assert.equal(esperaResposta({ id: "t", data: {} }, fluxo("sendButtons")), false);
  assert.equal(esperaResposta({ id: "t", data: {} }, fluxo("sendText")), false);
  assert.equal(esperaResposta({ id: "t", data: {} }, { nodes: [], edges: [] }), false); // último bloco
});

test("uma pergunta seguida de Condição espera a resposta (a Condição lê a resposta)", () => {
  assert.equal(esperaResposta({ id: "t", data: {} }, fluxo("condition")), true);
});

test("a escolha feita no bloco vale; com \"Sem resposta\" ligado, sempre espera", () => {
  assert.equal(esperaResposta({ id: "t", data: { esperarResposta: true } }, fluxo("sendButtons")), true);
  assert.equal(esperaResposta({ id: "t", data: { esperarResposta: false } }, fluxo("condition")), false);
  assert.equal(esperaResposta({ id: "t", data: { esperarResposta: false, timeoutSegundos: 600 } }, fluxo("sendButtons")), true);
});
