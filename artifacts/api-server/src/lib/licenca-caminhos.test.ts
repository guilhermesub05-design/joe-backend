import { test } from "node:test";
import assert from "node:assert/strict";
import { caminhoLivre, caminhoNaApi } from "./licenca-caminhos.ts";

test("empresa suspensa: o que a porta recebe de verdade (com o /api da montagem) continua livre", () => {
  // É o req.originalUrl que chega à porta, com o /api na frente.
  for (const u of ["/api/me", "/api/me/", "/api/me?x=1", "/api/logout", "/api/portals", "/api/plano", "/api/plano/assinatura",
    "/api/plano/uso", "/api/plano/assinar", "/api/support/tickets", "/api/support/ai", "/api/health"]) {
    assert.equal(caminhoLivre(u), true, u);
  }
  // E sem o /api (relativo à montagem), também.
  for (const u of ["/me", "/plano/assinatura", "/support/tickets"]) assert.equal(caminhoLivre(u), true, u);
});

test("empresa suspensa: as rotas de trabalho continuam fechadas", () => {
  for (const u of ["/api/leads", "/api/leads/1", "/api/board", "/api/planoXYZ", "/api/mensagens", "/api", "/api/", "/",
    "/apiplano", "/api/api/me", "/api/admin/cobranca", "/api/meus-dados", "/api/supporte"]) {
    assert.equal(caminhoLivre(u), false, u);
  }
});

test("caminhoNaApi: tira só o /api da montagem, a query e o fragmento", () => {
  assert.equal(caminhoNaApi("/api/plano/uso?x=1#y"), "/plano/uso");
  assert.equal(caminhoNaApi("/api"), "/");
  assert.equal(caminhoNaApi("/apiplano"), "/apiplano");
  assert.equal(caminhoNaApi(""), "/");
});
