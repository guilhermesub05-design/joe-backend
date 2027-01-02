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
  const t0 = new Date("2027-01-01T10:00:00Z"), antes = new Date("2026-12-20T10:00:00Z"), depois = new Date("2027-01-02T10:00:00Z");
  assert.deepEqual(resultadoDosTocados([
    { ganho: true, perdido: false, valor: 1000, fechadoEm: depois, primeiraAcao: t0 },
    { ganho: false, perdido: true, valor: 5, fechadoEm: null, primeiraAcao: t0 },
    { ganho: false, perdido: false, valor: 9, fechadoEm: null, primeiraAcao: t0 },
    { ganho: true, perdido: false, valor: 500, fechadoEm: depois, primeiraAcao: t0 },
    { ganho: true, perdido: false, valor: 7777, fechadoEm: antes, primeiraAcao: t0 }, // já estava ganho: não é do JOE
    { ganho: true, perdido: false, valor: 8888, fechadoEm: null, primeiraAcao: t0 }, // ganho sem data: não credita
  ]), { ganhos: 2, valorGanho: 1500, perdidos: 1, abertos: 1, jaFechados: 2 });
});
