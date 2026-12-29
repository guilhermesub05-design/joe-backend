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

test("revisão do #32: 'já conversou' casa pelo telefone canônico com DDD, nunca só pelo final", async () => {
  const { conversouPeloTelefone, chaveDoTelefone } = await import("./whatsapp-canal-regras.ts");
  const conversas = new Map([["5531988887777@s.whatsapp.net", [{ fromMe: false }]], ["5511900001111@s.whatsapp.net", [{ fromMe: true }]]]);
  assert.equal(conversouPeloTelefone("(31) 98888-7777", conversas), true, "mesmo número com DDD");
  assert.equal(conversouPeloTelefone("+55 31 98888-7777", conversas), true);
  assert.equal(conversouPeloTelefone("(21) 98888-7777", conversas), false, "mesmo final-8 em outro DDD não casa");
  assert.equal(conversouPeloTelefone("98888-7777", conversas), false, "sem DDD não identifica ninguém");
  assert.equal(conversouPeloTelefone("(11) 90000-1111", conversas), false, "só mensagem nossa não conta");
  assert.equal(chaveDoTelefone("31 8888-7777"), "5531988887777", "celular de 8 dígitos ganha o 9");
  assert.equal(conversouPeloTelefone("(31) 98888-7777", new Map([["5531988887777@lid", [{ fromMe: false }]]])), false, "conversa sem telefone (lid) não casa");
});
