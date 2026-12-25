import { test } from "node:test";
import assert from "node:assert/strict";
import { enderecoParaAcordar, ehPedidoDeAcordar } from "./manter-acordado-regras.ts";

test("só o endereço do JOE é chamado (nos testes e no computador, nada)", () => {
  assert.equal(enderecoParaAcordar("joeapp.com.br"), "https://joeapp.com.br");
  assert.equal(enderecoParaAcordar("www.joeapp.com.br:443"), "https://www.joeapp.com.br");
  assert.equal(enderecoParaAcordar("127.0.0.1:8098"), null);
  assert.equal(enderecoParaAcordar("localhost:8080"), null);
  assert.equal(enderecoParaAcordar("app.empresa-cliente.com.br"), null);
  assert.equal(enderecoParaAcordar(undefined), null);
});

test("o pedido do próprio JOE se reconhece pelo cabeçalho (fica fora do log)", () => {
  assert.equal(ehPedidoDeAcordar({ headers: { "x-joe-acordado": "1" } }), true);
  assert.equal(ehPedidoDeAcordar({ headers: {} }), false);
});
