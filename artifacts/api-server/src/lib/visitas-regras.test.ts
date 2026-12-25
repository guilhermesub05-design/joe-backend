import { test } from "node:test";
import assert from "node:assert/strict";
import { inicioDoPeriodo, lerVisita, metros, registroDaVisita } from "./visitas-regras.ts";

test("o pedido da visita: o negócio, o GPS obrigatório, o resultado conhecido e a nota limpa (melhorias-65)", () => {
  assert.deepEqual(lerVisita({ lead_id: "12", lat: -19.92, lng: -43.93, precisao: 12.6, resultado: "falou", nota: "  Pediu o catálogo.\r\n " }),
    { leadId: 12, lat: -19.92, lng: -43.93, precisao: 13, resultado: "falou", nota: "Pediu o catálogo." });
  assert.deepEqual(lerVisita({ lead_id: 5, lat: 1, lng: 2, resultado: "inventado", nota: "" }), { leadId: 5, lat: 1, lng: 2, precisao: null, resultado: "", nota: null });
  assert.deepEqual(lerVisita({ lead_id: 0, lat: 1, lng: 2 }), { erro: "Negócio inválido." });
  for (const ruim of [{ lat: null, lng: 2 }, { lat: 91, lng: 2 }, { lat: 0, lng: 0 }, { lat: "x", lng: 2 }]) {
    assert.match((lerVisita({ lead_id: 1, ...ruim }) as { erro: string }).erro, /libere o GPS/);
  }
  assert.equal((lerVisita({ lead_id: 1, lat: 1, lng: 1, nota: "x".repeat(900) }) as { nota: string }).nota.length, 500);
});

test("a distância até o cliente (melhorias-65)", () => {
  const d = metros({ lat: -19.9245, lng: -43.9352 }, { lat: -19.9240123, lng: -43.935 });
  assert.ok(d > 55 && d < 65, String(d));
  assert.equal(Math.round(metros({ lat: 0, lng: 0 }, { lat: 0, lng: 0 })), 0);
});

test("o registro no Histórico: perto, longe, sem ponto e com a nota (melhorias-65)", () => {
  assert.deepEqual(registroDaVisita({ resultado: "falou", nota: "Pediu o\ncatálogo", distancia: 35, precisao: 12 }),
    { titulo: "Visita: Falei com o contato", descricao: "a 35 m do cliente · GPS com precisão de 12 m · “Pediu o catálogo”" });
  assert.deepEqual(registroDaVisita({ resultado: "", nota: null, distancia: 2400, precisao: null }),
    { titulo: "Visita registrada", descricao: "registrada a 2,4 km do ponto do cliente" });
  assert.deepEqual(registroDaVisita({ resultado: "ausente", nota: null, distancia: null, precisao: 0 }),
    { titulo: "Visita: Não estava", descricao: "o negócio ainda não tem ponto no mapa · GPS com precisão de 1 m" });
});

test("o período do mapa de visitas: hoje desde a meia-noite de Brasília, 7 e 30 dias (melhorias-65)", () => {
  const agora = new Date("2026-11-13T02:30:00Z");   // 23:30 de 12/11 em Brasília
  assert.deepEqual(inicioDoPeriodo("hoje", agora), { periodo: "hoje", desde: new Date("2026-11-12T03:00:00Z") });
  assert.deepEqual(inicioDoPeriodo(undefined, new Date("2026-11-13T15:00:00Z")), { periodo: "hoje", desde: new Date("2026-11-13T03:00:00Z") });
  assert.deepEqual(inicioDoPeriodo("7d", agora), { periodo: "7d", desde: new Date("2026-11-06T02:30:00Z") });
  assert.equal(inicioDoPeriodo("30d", agora).periodo, "30d");
});
