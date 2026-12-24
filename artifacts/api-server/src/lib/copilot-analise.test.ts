import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizaAnalise } from "./copilot-analise.ts";

test("JSON vazio, null ou de tipo errado vira uma análise vazia, mas completa", () => {
  for (const bruto of [null, undefined, "texto solto", 42, [], {}]) {
    const a = normalizaAnalise(bruto);
    assert.equal(a.temperatura.score, 0);
    assert.equal(a.temperatura.classificacao, "frio");
    for (const k of ["dores", "oportunidades", "riscos", "objecoes", "proximos_passos", "participantes", "alertas_de_qualidade"] as const) {
      assert.ok(Array.isArray(a[k]), `${k} é lista`);
      assert.equal(a[k].length, 0);
    }
    for (const q of ["budget", "authority", "need", "timeline"] as const) assert.equal(a.bant[q].status, "ausente");
  }
});

test("null no meio de uma lista não chega à tela; frase solta vira objeto", () => {
  const a = normalizaAnalise({
    dores: [null, "Planilha manual", { dor: "Retrabalho", gravidade: "alta" }, 7, ["x"], ""],
    oportunidades: [null, "Módulo fiscal"],
    riscos: [undefined, "Concorrente barato"],
    objecoes: [false, "Preço"],
    proximos_passos: [null, "Enviar proposta"],
  });
  assert.deepEqual(a.dores, [{ dor: "Planilha manual" }, { dor: "Retrabalho", gravidade: "alta" }, { dor: "7" }]);
  assert.deepEqual(a.oportunidades, [{ descricao: "Módulo fiscal" }]);
  assert.deepEqual(a.riscos, [{ risco: "Concorrente barato" }]);
  assert.deepEqual(a.objecoes, [{ objecao: "Preço" }]);
  assert.deepEqual(a.proximos_passos, [{ acao: "Enviar proposta" }]);
});

test("participantes e alertas: só texto — sem 'null' nem '[object Object]'", () => {
  const a = normalizaAnalise({
    participantes: ["Ana", null, { nome: "Carlos" }, "", 3],
    alertas_de_qualidade: [null, { alerta: "Áudio baixo" }, "Trecho inaudível"],
  });
  assert.deepEqual(a.participantes, ["Ana", "Carlos", "3"]);
  assert.deepEqual(a.alertas_de_qualidade, ["Áudio baixo", "Trecho inaudível"]);
});

test("BANT como string não é espalhado letra por letra", () => {
  const a = normalizaAnalise({ bant: { budget: "confirmado", need: { status: "parcial", evidencia: "x" }, authority: null, timeline: ["x"] } });
  assert.equal(a.bant.budget.status, "ausente");
  assert.equal(Object.prototype.hasOwnProperty.call(a.bant.budget, "0"), false);
  assert.equal(a.bant.need.status, "parcial");
  assert.equal(a.bant.need.evidencia, "x");
  assert.equal(a.bant.authority.status, "ausente");
  assert.equal(a.bant.timeline.status, "ausente");
  assert.equal(normalizaAnalise({ bant: "tudo ok" }).bant.budget.status, "ausente");
});

test("temperatura: score fora da faixa é limitado; classificação inválida vem do score", () => {
  assert.equal(normalizaAnalise({ temperatura: { score: 250 } }).temperatura.score, 100);
  assert.equal(normalizaAnalise({ temperatura: { score: -5 } }).temperatura.score, 0);
  assert.equal(normalizaAnalise({ temperatura: { score: "abc" } }).temperatura.score, 0);
  assert.equal(normalizaAnalise({ temperatura: { score: 75, classificacao: "fervendo" } }).temperatura.classificacao, "quente");
  assert.equal(normalizaAnalise({ temperatura: { score: 50 } }).temperatura.classificacao, "morno");
});
