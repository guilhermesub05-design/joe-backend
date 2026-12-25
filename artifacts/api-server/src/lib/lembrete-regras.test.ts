import { test } from "node:test";
import assert from "node:assert/strict";
import { horaDaTarefa, lerDiasDoLembrete, respondeu, textoDoLembrete, venceEm } from "./lembrete-regras.ts";
import { paresDoEnvio } from "./email-historico-regras.ts";

test("os dias do lembrete e o vencimento (melhorias-64)", () => {
  assert.equal(lerDiasDoLembrete("3"), 3); assert.equal(lerDiasDoLembrete(0), 0); assert.equal(lerDiasDoLembrete(30), 0); assert.equal(lerDiasDoLembrete("x"), 0);
  assert.deepEqual(venceEm(new Date("2026-11-13T12:00:00Z"), 3), new Date("2026-11-16T12:00:00Z"));
});

test("respondeu? só mensagem do cliente depois do envio (melhorias-64)", () => {
  const desde = new Date("2026-11-13T12:00:00Z");
  assert.equal(respondeu([{ de_email: "ANA@cliente.com", date: "2026-11-14T10:00:00Z" }], "ana@cliente.com", desde), true);
  assert.equal(respondeu([{ de_email: "ana@cliente.com", date: "2026-11-12T10:00:00Z" }, { de_email: "eu@empresa.com", date: "2026-11-14T10:00:00Z" }], "ana@cliente.com", desde), false);
  assert.equal(respondeu([], "ana@cliente.com", desde), false);
});

test("a tarefa na Agenda: o próximo dia útil às 9h de Brasília (melhorias-64)", () => {
  assert.equal(horaDaTarefa(new Date("2026-11-13T10:00:00Z")).toISOString(), "2026-11-13T12:00:00.000Z");  // sexta, 7h → sexta 9h
  assert.equal(horaDaTarefa(new Date("2026-11-13T15:00:00Z")).toISOString(), "2026-11-16T12:00:00.000Z");  // sexta, 12h → segunda 9h
  assert.equal(horaDaTarefa(new Date("2026-11-15T15:00:00Z")).toISOString(), "2026-11-16T12:00:00.000Z");  // domingo → segunda 9h
  assert.equal(horaDaTarefa(new Date("2026-11-17T02:00:00Z")).toISOString(), "2026-11-17T12:00:00.000Z");  // segunda 23h → terça 9h
});

test("o texto do aviso e da tarefa; e o par endereço-negócio do envio (melhorias-64)", () => {
  const t = textoDoLembrete({ nome: "Ana", empresa: "Cliente SA", assunto: "Proposta", enviadoEm: new Date("2026-11-10T15:00:00Z"), dias: 3, semLeitura: false });
  assert.equal(t.titulo, "Cliente SA não respondeu o e-mail");
  assert.equal(t.mensagem, 'Ana (Cliente SA) não respondeu "Proposta", enviado em 10/11 (3 dias). Em E-mail › Sem resposta, o JOE escreve o follow-up.');
  assert.equal(t.tarefa, "Follow-up: Cliente SA (sem resposta ao e-mail)");
  assert.match(textoDoLembrete({ nome: "", empresa: "", assunto: "", enviadoEm: new Date(), dias: 1, semLeitura: true }).mensagem, /^O cliente não respondeu "\(sem assunto\)".+\(1 dia\).+confira se a resposta chegou\.$/);
  assert.deepEqual(paresDoEnvio(["ana@cliente.com", "beto@cliente.com"], [{ id: 1, email: "Ana@cliente.com", contactId: null, aberto: true, atualizado: null }], []), [{ id: 1, endereco: "ana@cliente.com" }]);
});
