import { test } from "node:test";
import assert from "node:assert/strict";
import { cadenciaDoTexto, propostaVencida, horarioComercial, situacaoDoFollowup, canalDoFollowup, mensagemPadrao, textoFinal } from "./followup-regras.ts";

const D = 86_400_000;
const agora = new Date("2026-11-04T15:00:00Z"); // quarta, 12h em Brasília

test("a cadência: de 1 a 3 etapas, dias crescentes de 1 a 60; o resto vira o padrão (2 e 5)", () => {
  assert.deepEqual(cadenciaDoTexto("2, 5"), [2, 5]);
  assert.deepEqual(cadenciaDoTexto("1;3;7"), [1, 3, 7]);
  assert.deepEqual(cadenciaDoTexto("5,2"), [2, 5]);
  assert.deepEqual(cadenciaDoTexto("0,3"), [2, 5]);
  assert.deepEqual(cadenciaDoTexto("1,2,3,4"), [2, 5]);
  assert.deepEqual(cadenciaDoTexto(""), [2, 5]);
});

test("a validade e o horário comercial (Brasília)", () => {
  assert.equal(propostaVencida("2026-11-03", agora), true);
  assert.equal(propostaVencida("2026-11-04", agora), false);
  assert.equal(propostaVencida("30 dias", agora), false);
  assert.equal(horarioComercial(agora), true);
  assert.equal(horarioComercial(new Date("2026-11-04T23:30:00Z")), false); // 20h30
  assert.equal(horarioComercial(new Date("2026-11-08T15:00:00Z")), false); // domingo
});

test("quando preparar: abriu há 2 dias → etapa 1; esperando aprovação, não prepara outra; a 2ª respeita o intervalo depois da decisão; aceita, recusada ou vencida param", () => {
  const p = (dias: number, extra = {}) => ({ status: "enviado", abertaEm: new Date(agora.getTime() - dias * D), validade: null, ...extra });
  assert.deepEqual(situacaoDoFollowup(p(1), false, [], [2, 5], agora), { tipo: "esperar", motivo: "cedo", quando: new Date(agora.getTime() + D) });
  assert.deepEqual(situacaoDoFollowup(p(2), false, [], [2, 5], agora), { tipo: "preparar", etapa: 1 });
  const e1 = (st: string, decidido: number | null) => ({ etapa: 1, status: st, criadoEm: new Date(agora.getTime() - 4 * D), decididoEm: decidido === null ? null : new Date(agora.getTime() - decidido * D) });
  assert.equal(situacaoDoFollowup(p(6), false, [e1("aguardando", null)], [2, 5], agora).tipo, "esperar");
  assert.deepEqual(situacaoDoFollowup(p(6), false, [e1("enviado", 3)], [2, 5], agora), { tipo: "preparar", etapa: 2 });
  assert.equal(situacaoDoFollowup(p(6), false, [e1("enviado", 1)], [2, 5], agora).tipo, "esperar"); // aprovada ontem: a 2ª só daqui a 2 dias
  assert.deepEqual(situacaoDoFollowup(p(9), false, [e1("descartado", 6), { ...e1("enviado", 3), etapa: 2 }], [2, 5], agora), { tipo: "esperar", motivo: "fim_da_cadencia" });
  assert.deepEqual(situacaoDoFollowup(p(3), true, [], [2, 5], agora), { tipo: "parar", motivo: "aceita" });
  assert.deepEqual(situacaoDoFollowup(p(3, { status: "rejeitado" }), false, [], [2, 5], agora), { tipo: "parar", motivo: "fechada" });
  assert.deepEqual(situacaoDoFollowup(p(3, { validade: "2026-11-01" }), false, [], [2, 5], agora), { tipo: "parar", motivo: "vencida" });
  assert.deepEqual(situacaoDoFollowup({ status: "enviado", abertaEm: null, validade: null }, false, [], [2, 5], agora), { tipo: "esperar", motivo: "nao_aberta" });
});

test("o canal: WhatsApp sempre que há telefone (conectado ou não); e-mail sem telefone; o preferido manda", () => {
  const d = { telefone: "(31) 99172-7502", email: "ana@reis.com.br", emailConfigurado: true };
  assert.deepEqual(canalDoFollowup("auto", d), { canal: "whatsapp", para: "31991727502" });
  assert.deepEqual(canalDoFollowup("auto", { ...d, telefone: null }), { canal: "email", para: "ana@reis.com.br" });
  assert.deepEqual(canalDoFollowup("email", d), { canal: "email", para: "ana@reis.com.br" });
  assert.deepEqual(canalDoFollowup("whatsapp", d), { canal: "whatsapp", para: "31991727502" });
  assert.equal(canalDoFollowup("whatsapp", { ...d, telefone: "" }), null);
  assert.equal(canalDoFollowup("auto", { telefone: "123", email: "sem-arroba", emailConfigurado: true }), null);
  assert.equal(canalDoFollowup("auto", { telefone: null, email: "ana@reis.com.br", emailConfigurado: false }), null);
});

test("a mensagem de reserva e o texto final (o link vai sempre)", () => {
  const m1 = mensagemPadrao({ etapa: 1, total: 2, canal: "email", contato: "Ana Reis", titulo: "Obra da sede", link: "https://joeapp.com.br/proposta/abc", vendedor: "Rita Campos", validade: "2026-11-30" });
  assert.equal(m1.assunto, "Sobre a proposta: Obra da sede");
  assert.match(m1.texto, /^Oi, Ana! .*Obra da sede.*https:\/\/joeapp\.com\.br\/proposta\/abc\n\nRita Campos$/s);
  const m2 = mensagemPadrao({ etapa: 2, total: 2, canal: "whatsapp", contato: null, titulo: "Obra", link: "L", vendedor: null, validade: "2026-11-30" });
  assert.equal(m2.assunto, null);
  assert.match(m2.texto, /^Olá! Passando uma última vez.*\(válida até 30\/11\/2026\)/);
  assert.equal(textoFinal("Oi Ana, ficou alguma dúvida sobre a proposta?", "https://x/p", "reserva"), "Oi Ana, ficou alguma dúvida sobre a proposta?\n\nhttps://x/p");
  assert.equal(textoFinal("curto", "L", "reserva"), "reserva");
  assert.equal(textoFinal("Oi Ana, segue o link https://x/p para revisar.", "https://x/p", "r"), "Oi Ana, segue o link https://x/p para revisar.");
});
