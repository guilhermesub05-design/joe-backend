import { test } from "node:test";
import assert from "node:assert/strict";
import { chaveSla, regraSla, prazos, somarHorasUteis, horasUteisEntre, feriadosDoAno, estadoDoRelogio, avisosDevidos, statusNovo, textoDeHoras, SLA_CRITICO } from "./suporte-sla-regras.ts";

const br = (s: string) => new Date(s + "-03:00");

test("régua por plano: chave interna vira o nome de venda; Custom e crítico", () => {
  assert.equal(chaveSla("standard"), "starter");
  assert.equal(chaveSla("free"), "starter");
  assert.equal(chaveSla("pro"), "essential");
  assert.equal(chaveSla("business"), "pro");
  assert.equal(chaveSla("ultra"), "scale");
  assert.equal(chaveSla("free", true), "custom");
  assert.deepEqual(regraSla("scale", "critica"), SLA_CRITICO);
  assert.equal(regraSla("scale", "alta").respostaH, 2);
});

test("horas úteis: sexta 17h + 2h úteis cai na segunda 10h", () => {
  assert.equal(somarHorasUteis(br("2027-01-08T17:00:00"), 2).toISOString(), br("2027-01-11T10:00:00").toISOString());
  // Fora do expediente começa a contar às 9h do próximo dia útil.
  assert.equal(somarHorasUteis(br("2027-01-09T15:00:00"), 1).toISOString(), br("2027-01-11T10:00:00").toISOString());
  assert.equal(horasUteisEntre(br("2027-01-08T17:00:00"), br("2027-01-11T10:00:00")), 2);
});

test("feriado nacional não conta: Natal, Ano-Novo e Sexta-feira Santa", () => {
  const f = feriadosDoAno(2027);
  assert.ok(f.has("2027-12-25") && f.has("2027-01-01") && f.has("2027-11-20"));
  assert.ok(f.has("2027-03-26"), "Sexta-feira Santa de 2027");
  // Quinta 24/12/2026 17h + 4h úteis: 1h na quinta, 25 é feriado, 3h na segunda 28.
  assert.equal(somarHorasUteis(br("2026-12-24T17:00:00"), 4).toISOString(), br("2026-12-28T12:00:00").toISOString());
});

test("prazos: Starter 24h úteis para responder; crítico em hora corrida no sábado", () => {
  const p = prazos(br("2027-01-11T09:00:00"), regraSla("starter", "media"));
  assert.equal(p.responderAte.toISOString(), br("2027-01-13T15:00:00").toISOString());
  const c = prazos(br("2027-01-09T22:00:00"), regraSla("starter", "critica"));
  assert.equal(c.responderAte.toISOString(), br("2027-01-09T23:00:00").toISOString());
  assert.equal(c.resolverAte.toISOString(), br("2027-01-10T06:00:00").toISOString());
});

test("relógio: no prazo, 80% gasto, estourado, cumprido e pausado", () => {
  const prazo = br("2027-01-11T17:00:00"); // régua de 8h úteis, aberto às 9h
  const e = (h: string, extra = {}) => estadoDoRelogio({ prazo, total: 8, corrida: false, agora: br(h), ...extra }).estado;
  assert.equal(e("2027-01-11T12:00:00"), "no_prazo");
  assert.equal(e("2027-01-11T15:30:00"), "atencao");
  assert.equal(e("2027-01-11T17:30:00"), "estourado");
  assert.equal(e("2027-01-11T18:00:00", { feitoEm: br("2027-01-11T16:00:00") }), "cumprido");
  assert.equal(e("2027-01-12T10:00:00", { feitoEm: br("2027-01-12T09:30:00") }), "cumprido_atrasado");
  assert.equal(e("2027-01-11T17:30:00", { pausado: true }), "pausado");
});

test("alertas: uma vez só; estouro direto manda só o do estouro", () => {
  assert.deepEqual(avisosDevidos("atencao", "no_prazo", {}), { enviar: ["resp80"], marcar: ["resp80"] });
  assert.deepEqual(avisosDevidos("atencao", "no_prazo", { resp80: 1 }), { enviar: [], marcar: [] });
  assert.deepEqual(avisosDevidos("estourado", "no_prazo", {}), { enviar: ["resp100"], marcar: ["resp80", "resp100"] });
  assert.deepEqual(avisosDevidos("cumprido", "estourado", { resol80: 1 }), { enviar: ["resol100"], marcar: ["resol80", "resol100"] });
});

test("estados antigos e texto do relógio", () => {
  assert.equal(statusNovo("respondido"), "aguardando_cliente");
  assert.equal(statusNovo("fechado"), "resolvido");
  assert.equal(statusNovo("xyz"), "aberto");
  assert.equal(textoDeHoras(3.2, false), "3h12 úteis");
  assert.equal(textoDeHoras(27, false), "3 dias úteis");
  assert.equal(textoDeHoras(0.5, true), "30 min");
});
