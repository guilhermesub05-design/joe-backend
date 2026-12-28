import { test } from "node:test";
import assert from "node:assert/strict";
import { ehEmpresaDemo, semDestinosDeDemo } from "./envio-demo-regras.ts";

test("empresa de demonstração: a (DEMO) e a demonstração sem cadastro; a real com dados de exemplo não", () => {
  assert.equal(ehEmpresaDemo({ nome: "Metalúrgica Alfa (DEMO)" }), true);
  assert.equal(ehEmpresaDemo({ nome: "Exemplo", demonstracaoAte: new Date() }), true);
  assert.equal(ehEmpresaDemo({ nome: "Cliente Real Ltda", demonstracaoAte: null }), false);
  assert.equal(ehEmpresaDemo(null), false);
});

test("destinatários @demo.joe saem da lista (com nome e em string separada por vírgula)", () => {
  assert.deepEqual(semDestinosDeDemo(["ana@cliente.com", "roberto@demo.joe", "Rita <rita@DEMO.joe>"]), { ficam: ["ana@cliente.com"], tirados: 2 });
  assert.deepEqual(semDestinosDeDemo("a@x.com, b@demo.joe"), { ficam: ["a@x.com"], tirados: 1 });
  assert.deepEqual(semDestinosDeDemo(undefined), { ficam: [], tirados: 0 });
});
