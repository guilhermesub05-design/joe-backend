// Issue #4 (B2): a regra do Histórico, sem banco.
import { test } from "node:test";
import assert from "node:assert/strict";
import { vaiParaHistorico, negocioAberto, recadoDoHistorico, lerDataDeCorte, DIAS_PARA_HISTORICO } from "./historico-regras.ts";

const agora = new Date("2026-12-27T12:00:00Z");
const diasAtras = (n: number) => new Date(agora.getTime() - n * 86_400_000);

test("aberto com a data original de mais de 180 dias vai para o Histórico; 180 dias ou menos fica", () => {
  assert.equal(DIAS_PARA_HISTORICO, 180);
  assert.equal(vaiParaHistorico({ aberto: true, dataOriginal: new Date("2022-03-10T00:00:00Z"), agora }), true);
  assert.equal(vaiParaHistorico({ aberto: true, dataOriginal: diasAtras(181), agora }), true);
  assert.equal(vaiParaHistorico({ aberto: true, dataOriginal: diasAtras(180), agora }), false);
  assert.equal(vaiParaHistorico({ aberto: true, dataOriginal: diasAtras(10), agora }), false);
});

test("ganho e perdido nunca vão sozinhos; sem a data original também não", () => {
  assert.equal(vaiParaHistorico({ aberto: false, dataOriginal: new Date("2022-03-10T00:00:00Z"), agora }), false);
  assert.equal(vaiParaHistorico({ aberto: true, dataOriginal: null, agora }), false);
  assert.equal(vaiParaHistorico({ aberto: true, dataOriginal: new Date("x"), agora }), false);
});

test("aberto = fora da coluna de ganhos e da de perdidos (sem colunas, pelo estágio)", () => {
  const ganhos = new Set([3]), perdas = new Set([4]);
  assert.equal(negocioAberto({ listId: 1 }, ganhos, perdas), true);
  assert.equal(negocioAberto({ listId: 3 }, ganhos, perdas), false);
  assert.equal(negocioAberto({ listId: 4 }, ganhos, perdas), false);
  assert.equal(negocioAberto({ listId: null, estagio: "prospeccao" }, ganhos, perdas), true);
  assert.equal(negocioAberto({ listId: null, estagio: "ganho" }, ganhos, perdas), false);
});

test("o recado do fim da importação diz quantos foram e como desarquivar o lote", () => {
  assert.equal(recadoDoHistorico(0), null);
  assert.match(recadoDoHistorico(1)!, /^1 negócio aberto .* foi para o Histórico/);
  assert.match(recadoDoHistorico(12)!, /12 negócios abertos .* foram para o Histórico/);
  assert.match(recadoDoHistorico(12)!, /nada foi apagado/);
  assert.match(recadoDoHistorico(12)!, /Kanban › Histórico .*Desarquivar o lote/);
});

test("data de corte: AAAA-MM-DD, nunca no futuro", () => {
  assert.equal(lerDataDeCorte("2025-01-01", agora)?.toISOString(), "2025-01-01T00:00:00.000Z");
  assert.equal(lerDataDeCorte("2027-01-01", agora), null);
  assert.equal(lerDataDeCorte("01/01/2025", agora), null);
  assert.equal(lerDataDeCorte(undefined, agora), null);
});
