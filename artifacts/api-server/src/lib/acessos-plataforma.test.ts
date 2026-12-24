import { test } from "node:test";
import assert from "node:assert/strict";
import { areaDoPedido, ehAlteracao, juntarArea, lerAreas, MAX_AREAS } from "./acessos-plataforma.ts";

test("a área de cada pedido, como o cliente reconhece no menu", () => {
  assert.equal(areaDoPedido("GET", "/leads"), "Kanban");
  assert.equal(areaDoPedido("POST", "/leads/move"), "Kanban");
  assert.equal(areaDoPedido("GET", "/contacts?page=2"), "Contatos");
  assert.equal(areaDoPedido("PUT", "/users/31"), "Usuários & Acessos");
  assert.equal(areaDoPedido("GET", "/analytics/funnel"), "Dashboard e Analytics");
  assert.equal(areaDoPedido("POST", "/importar/negocios"), "Importação de planilha");
  assert.equal(areaDoPedido("PATCH", "/objecoes/12"), "Kanban", "a memória de objeções é do negócio");
});

test("rotina da tela não conta como leitura; alteração no mesmo caminho conta", () => {
  assert.equal(areaDoPedido("GET", "/settings"), null, "carregada em toda entrada");
  assert.equal(areaDoPedido("POST", "/settings"), "Configurações");
  assert.equal(areaDoPedido("GET", "/notifications/unread-count"), null);
  assert.equal(areaDoPedido("GET", "/dm/unread?me=x"), null);
  assert.equal(areaDoPedido("GET", "/whatsapp/status"), null);
  assert.equal(areaDoPedido("GET", "/plano/uso"), null, "plataforma, não dado do cliente");
  assert.equal(areaDoPedido("GET", "/portals"), null);
});

test("alteração é o que não é leitura", () => {
  assert.equal(ehAlteracao("GET"), false);
  assert.equal(ehAlteracao("head"), false);
  assert.equal(ehAlteracao("DELETE"), true);
  assert.equal(ehAlteracao("PATCH"), true);
});

test("as áreas da visita: sem repetir, com limite, e JSON estragado vira lista nova", () => {
  let j = "[]";
  for (const a of ["Kanban", "Contatos", "Kanban"]) j = juntarArea(j, a);
  assert.deepEqual(lerAreas(j), ["Kanban", "Contatos"]);
  let muitas = "[]";
  for (let i = 0; i < 40; i++) muitas = juntarArea(muitas, "A" + i);
  assert.equal(lerAreas(muitas).length, MAX_AREAS);
  assert.deepEqual(lerAreas(juntarArea("{quebrado", "Kanban")), ["Kanban"]);
  assert.deepEqual(lerAreas("não é json"), []);
});
