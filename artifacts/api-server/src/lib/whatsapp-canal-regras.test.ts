import { test } from "node:test";
import assert from "node:assert/strict";
import { qrPermitido, decidirEnvio, ritmoPermite, RITMO_DO_LEMBRETE } from "./whatsapp-canal-regras.ts";

test("QR só nos planos de entrada (Starter, Essential) e no Custom", () => {
  assert.equal(qrPermitido("standard"), true);
  assert.equal(qrPermitido("pro"), true, "pro = Essential");
  assert.equal(qrPermitido("free"), true);
  assert.equal(qrPermitido("business"), false, "business = Pro");
  assert.equal(qrPermitido("ultra"), false, "ultra = Scale");
  assert.equal(qrPermitido("business", true), true, "Custom");
});

test("agente e campanha só pela oficial, em qualquer plano; manual pelo QR só onde o plano deixa", () => {
  assert.equal(decidirEnvio({ tipo: "agente", oficial: false, qrNoPlano: true }).ok, false);
  assert.equal(decidirEnvio({ tipo: "campanha", oficial: false, qrNoPlano: true }).ok, false);
  assert.equal(decidirEnvio({ tipo: "agente", oficial: true, qrNoPlano: false }).ok, true);
  assert.equal(decidirEnvio({ tipo: "manual", oficial: false, qrNoPlano: true }).ok, true);
  const d = decidirEnvio({ tipo: "manual", oficial: false, qrNoPlano: false });
  assert.equal(d.ok === false && d.codigo, "qr_fora_do_plano");
});

test("lembrete pelo QR: só para quem já conversou e dentro do ritmo", () => {
  const sem = decidirEnvio({ tipo: "lembrete", oficial: false, qrNoPlano: true, jaConversou: false, ritmoOk: true });
  assert.equal(sem.ok === false && sem.codigo, "sem_conversa");
  const rit = decidirEnvio({ tipo: "lembrete", oficial: false, qrNoPlano: true, jaConversou: true, ritmoOk: false });
  assert.equal(rit.ok === false && rit.codigo, "ritmo");
  assert.equal(decidirEnvio({ tipo: "lembrete", oficial: false, qrNoPlano: true, jaConversou: true, ritmoOk: true }).ok, true);
  const agora = 1_000_000_000;
  assert.equal(ritmoPermite(Array(RITMO_DO_LEMBRETE.porMinuto).fill(agora - 1_000), agora), false);
  assert.equal(ritmoPermite(Array(3).fill(agora - 1_000), agora), true);
  assert.equal(ritmoPermite(Array(RITMO_DO_LEMBRETE.porHora).fill(agora - 120_000), agora), false);
});
