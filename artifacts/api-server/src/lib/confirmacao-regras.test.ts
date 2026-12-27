// Issue #11 (B9): a confirmação forte e o que parece dado de teste.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fraseDeConfirmacao, confirmacaoBate, podeApagarEmMassa, motivoDeTeste } from "./confirmacao-regras.ts";

test("a frase traz o número à vista; bate sem diferença de acento, caixa ou espaço, e só com o mesmo número", () => {
  const f = fraseDeConfirmacao("apagar", 312, "negócio", "negócios");
  assert.equal(f, "APAGAR 312 NEGÓCIOS");
  assert.equal(fraseDeConfirmacao("apagar", 1, "negócio", "negócios"), "APAGAR 1 NEGÓCIO");
  assert.equal(fraseDeConfirmacao("apagar", 1200, "item", "itens"), "APAGAR 1.200 ITENS");
  assert.equal(confirmacaoBate("apagar 312 negocios", f), true);
  assert.equal(confirmacaoBate("  APAGAR   312 NEGÓCIOS ", f), true);
  assert.equal(confirmacaoBate("APAGAR 300 NEGÓCIOS", f), false, "frase velha não serve");
  assert.equal(confirmacaoBate("sim", f), false);
  assert.equal(confirmacaoBate(undefined, f), false);
});

test("apagar em massa: só o diretor (e o Master Admin); gestor e vendedor não", () => {
  assert.equal(podeApagarEmMassa("diretor"), true);
  assert.equal(podeApagarEmMassa("admin"), true);
  assert.equal(podeApagarEmMassa("gestor"), false);
  assert.equal(podeApagarEmMassa("vendedor"), false);
  assert.equal(podeApagarEmMassa(undefined), false);
});

test("dado de teste: e-mail, documento DEMO e nome com (exemplo)/teste; cliente de verdade passa", () => {
  assert.match(motivoDeTeste({ email: "ana@teste.com.br" })!, /e-mail de teste/);
  assert.match(motivoDeTeste({ email: "x@demo.joe" })!, /e-mail de teste/);
  assert.match(motivoDeTeste({ email: "joao@example.com" })!, /e-mail de teste/);
  assert.match(motivoDeTeste({ documento: "DEMO0001000100" })!, /DEMO/);
  assert.match(motivoDeTeste({ nome: "Agência Pulso Digital (exemplo)" })!, /nome de teste/);
  assert.match(motivoDeTeste({ empresa: "Empresa Teste Ltda" })!, /nome de teste/);
  assert.equal(motivoDeTeste({ nome: "Testoni Metalúrgica", email: "compras@testoni.com.br", documento: "12345678000199" }), null);
  assert.equal(motivoDeTeste({ nome: "Atestado Clínico", email: "a@b.com" }), null);
});
