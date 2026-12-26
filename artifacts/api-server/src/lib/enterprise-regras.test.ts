import { test } from "node:test";
import assert from "node:assert/strict";
import { ESCOLHAS, PLANO_DO_MASTER_ADMIN, escolhaDaEmpresa, gravarEscolha, nomeDaEscolha } from "./enterprise-regras.ts";

test("o Enterprise é o Ultra com a marca; os planos gravam sem ela; o resto não é escolha (melhorias-69)", () => {
  assert.deepEqual(gravarEscolha("enterprise"), { escolha: "enterprise", plano: "ultra", enterprise: true });
  assert.deepEqual(gravarEscolha("business"), { escolha: "business", plano: "business", enterprise: false });
  assert.deepEqual(gravarEscolha("ultra"), { escolha: "ultra", plano: "ultra", enterprise: false });
  for (const ruim of ["", "personalizado", "ENTERPRISE", null, undefined, "admin"]) assert.equal(gravarEscolha(ruim), null, String(ruim));
  assert.deepEqual([...ESCOLHAS], ["free", "standard", "pro", "business", "ultra", "enterprise"]);
  assert.equal(nomeDaEscolha("enterprise"), "Enterprise");
  assert.equal(nomeDaEscolha("pro"), "Essencial"); // issue #17: a chave "pro" é vendida como Essencial
});

test("a marca só vale em cima do Ultra; o Master Admin fica no plano mais alto (melhorias-69)", () => {
  assert.equal(escolhaDaEmpresa("ultra", true), "enterprise");
  assert.equal(escolhaDaEmpresa("ultra", false), "ultra");
  assert.equal(escolhaDaEmpresa("business", true), "business");
  assert.equal(escolhaDaEmpresa("free", null), "free");
  assert.equal(PLANO_DO_MASTER_ADMIN, "ultra");
});
