import { test } from "node:test";
import assert from "node:assert/strict";
import { tipoDoRegistro, resultadoDosTocados } from "./painel-regras.ts";

test("painel: classifica o que o JOE fez pelo histórico e ignora o que foi gente", () => {
  assert.equal(tipoDoRegistro("Agente JOE (Ana, confirmado)", "Follow-up marcado para seg., 04/01, 10:00"), "followup");
  assert.equal(tipoDoRegistro("Agente JOE (Ana, por voz, confirmado)", "Movido para \"Proposta\""), "mover");
  assert.equal(tipoDoRegistro("Agente JOE (Ana, confirmado)", "Dono: Vera"), "dono");
  assert.equal(tipoDoRegistro("Agente JOE (Ana, confirmado)", "Follow-up \"X\" remarcado para seg."), "remarcar");
  assert.equal(tipoDoRegistro("Agente JOE (Ana)", "Ligou e pediu proposta"), "nota");
  assert.equal(tipoDoRegistro("JOE (Meta)", "Mensagem no Instagram"), "lead_meta");
  assert.equal(tipoDoRegistro("Ana", "Movido para X"), null);
  assert.equal(tipoDoRegistro(null, null), null);
});
test("painel: resultado dos negócios tocados", () => {
  assert.deepEqual(resultadoDosTocados([{ ganho: true, perdido: false, valor: 1000 }, { ganho: false, perdido: true, valor: 5 }, { ganho: false, perdido: false, valor: 9 }, { ganho: true, perdido: false, valor: 500 }]),
    { ganhos: 2, valorGanho: 1500, perdidos: 1, abertos: 1 });
});
