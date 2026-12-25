import { test } from "node:test";
import assert from "node:assert/strict";
import { hostLocal, enderecoLocal, ehPedidoLocal, dominioPublico, bancoDeProducao, MARCA_VALE_DIAS } from "./ambiente-regras.ts";

test("nomes locais, com e sem porta", () => {
  for (const h of ["localhost", "localhost:8080", "127.0.0.1", "127.0.0.1:8080", "[::1]", "[::1]:8080", "::1", "joe.localhost", "LOCALHOST"]) assert.equal(hostLocal(h), true, h);
  for (const h of ["joeapp.com.br", "192.168.0.10", "10.0.0.2:8080", "meu-pc", ""]) assert.equal(hostLocal(h), false, h);
});

test("o pedido local é o do próprio computador, sem proxy no meio", () => {
  assert.equal(ehPedidoLocal({ hostname: "localhost", remoto: "127.0.0.1" }), true);
  assert.equal(ehPedidoLocal({ hostname: "localhost", remoto: "::ffff:127.0.0.1" }), true);
  assert.equal(ehPedidoLocal({ hostname: "127.0.0.1", remoto: "::1", encaminhado: "" }), true);
  assert.equal(ehPedidoLocal({ hostname: "localhost", remoto: "127.0.0.1", encaminhado: "200.1.2.3" }), false, "atrás de um proxy (a hospedagem)");
  assert.equal(ehPedidoLocal({ hostname: "joeapp.com.br", remoto: "127.0.0.1" }), false, "o site, mesmo com o proxy na mesma máquina");
  assert.equal(ehPedidoLocal({ hostname: "localhost", remoto: "192.168.0.5" }), false, "outro computador da rede");
  assert.equal(enderecoLocal(undefined), false);
});

test("domínio público: só domínio de verdade", () => {
  assert.equal(dominioPublico("joeapp.com.br"), "joeapp.com.br");
  assert.equal(dominioPublico("JoeApp.com.br:443"), "joeapp.com.br");
  assert.equal(dominioPublico("www.joeapp.com.br."), "www.joeapp.com.br");
  for (const h of ["localhost", "127.0.0.1", "192.168.0.10:8080", "[::1]:8080", "meu-pc", "joe.local", "servidor.lan", "app.test", ""]) {
    assert.equal(dominioPublico(h), null, h);
  }
});

test("banco de produção: a anotação do domínio, se for recente", () => {
  const agora = new Date("2026-10-03T12:00:00Z");
  assert.deepEqual(bancoDeProducao({ valor: "joeapp.com.br", atualizadoEm: new Date("2026-10-03T11:50:00Z") }, agora),
    { dominio: "joeapp.com.br", visto_em: "2026-10-03T11:50:00.000Z" });
  const velha = new Date(agora.getTime() - (MARCA_VALE_DIAS + 1) * 86_400_000);
  assert.equal(bancoDeProducao({ valor: "joeapp.com.br", atualizadoEm: velha }, agora), null, "anotação de mais de um mês");
  assert.equal(bancoDeProducao(null, agora), null);
});
