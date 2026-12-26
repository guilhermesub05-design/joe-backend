import { test } from "node:test";
import assert from "node:assert/strict";
import { estimativaMeta, lerVolume } from "./custo-meta-regras.ts";

test("custo Meta: estimativa por tipo de mensagem, atendimento com as 1.000 grátis, repasse sem margem", () => {
  const e = estimativaMeta(lerVolume({ marketing: 1000, utilidade: "2000", autenticacao: 0, servico: 1500 }));
  assert.deepEqual(e.linhas.map((l) => [l.tipo, l.total]), [["marketing", 321.7], ["utilidade", 70], ["autenticacao", 0], ["servico", 17.5]]);
  assert.equal(e.total_mes, 409.2);
  assert.match(e.repasse, /sem margem do JOE/);
  assert.deepEqual(lerVolume({ marketing: -5, utilidade: "abc" }), { marketing: 0, utilidade: 0, autenticacao: 0, servico: 0 });
});
