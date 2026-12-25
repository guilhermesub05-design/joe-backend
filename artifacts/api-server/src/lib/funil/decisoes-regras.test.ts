import { test } from "node:test";
import assert from "node:assert/strict";
import { MOTIVOS, lerMotivo, finalDoTelefone, descreverDecisao } from "./decisoes-regras.ts";

test("decisões do funil: o motivo desconhecido vira erro; os 4 últimos dígitos; os textos com o que fazer", () => {
  assert.equal(lerMotivo("sem_fluxo"), "sem_fluxo");
  assert.equal(lerMotivo("qualquer"), "erro");
  assert.equal(lerMotivo(undefined), "erro");
  assert.equal(finalDoTelefone("5531991727502"), "7502");
  assert.equal(finalDoTelefone("+55 (31) 99172-7502"), "7502");
  assert.equal(finalDoTelefone("12"), null);
  assert.deepEqual(descreverDecisao("sem_fluxo"), { tom: "erro", titulo: "Sem resposta: nenhum fluxo salvo nesta empresa", explicacao: MOTIVOS.sem_fluxo.explicacao });
  assert.equal(descreverDecisao("iniciou", "Boas-vindas").titulo, "Respondeu: o fluxo “Boas-vindas” começou");
  assert.equal(descreverDecisao("iniciou").titulo, "Respondeu: o fluxo começou");
  assert.equal(descreverDecisao("recomecou").titulo, "Respondeu: o fluxo recomeçou");
  assert.equal(descreverDecisao("erro", "sessão não conectada").explicacao, "O que aconteceu: sessão não conectada");
  assert.match(descreverDecisao("erro").explicacao, /WhatsApp está conectado/);
  assert.match(descreverDecisao("contato_novo_desligado").explicacao, /ligue “Responder números novos”/);
  assert.match(descreverDecisao("ja_concluiu").explicacao, /ligue “Responder de novo quem já terminou”/);
  // Todo motivo tem título; os que são problema dizem o que fazer.
  for (const [k, v] of Object.entries(MOTIVOS)) {
    assert.ok(v.titulo.length > 5, k);
    if (v.tom === "erro" && k !== "erro") assert.ok(v.explicacao.length > 10, k);
  }
});
