import { test } from "node:test";
import assert from "node:assert/strict";
import { assinarEstado, lerEstado, urlDeAutorizacao, emailDoIdToken, corpoDoEvento, meetDoEvento, mensagemDoErroDoGoogle, duracaoValida } from "./google-agenda-regras.ts";

test("o state do OAuth: assinado, com prazo; mexido, de outro segredo ou vencido não vale", () => {
  const agora = 1_800_000_000_000;
  const s = assinarEstado("segredo", 7, 3, agora);
  const e = lerEstado("segredo", s, agora + 60_000);
  assert.equal(e?.u, 7); assert.equal(e?.o, 3);
  assert.equal(lerEstado("outro", s, agora), null);
  assert.equal(lerEstado("segredo", s, agora + 11 * 60_000), null);
  const [c, a] = s.split(".");
  const mexido = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(c!, "base64url").toString()), u: 8 })).toString("base64url");
  assert.equal(lerEstado("segredo", `${mexido}.${a}`, agora), null);
  assert.equal(lerEstado("segredo", "lixo", agora), null);
  assert.equal(lerEstado("", s, agora), null);
});

test("o endereço do consentimento pede a agenda, a autorização permanente e o consentimento de novo", () => {
  const u = new URL(urlDeAutorizacao({ base: "https://accounts.google.com/o/oauth2/v2/auth", clientId: "cid", redirect: "https://joeapp.com.br/api/google/agenda/retorno", estado: "st" }));
  assert.equal(u.searchParams.get("scope"), "openid email https://www.googleapis.com/auth/calendar.events");
  assert.equal(u.searchParams.get("access_type"), "offline");
  assert.equal(u.searchParams.get("prompt"), "consent");
  assert.equal(u.searchParams.get("redirect_uri"), "https://joeapp.com.br/api/google/agenda/retorno");
  assert.equal(u.searchParams.get("state"), "st");
});

test("o e-mail sai do id_token; o evento leva fuso, duração, convidado e o pedido do Meet; o link do Meet é reconhecido", () => {
  const tok = ["x", Buffer.from(JSON.stringify({ email: "Rita@Gmail.com" })).toString("base64url"), "y"].join(".");
  assert.equal(emailDoIdToken(tok), "rita@gmail.com");
  assert.equal(emailDoIdToken("nada"), null);
  const ev = corpoDoEvento({ titulo: "Apresentação", descricao: "Levar a proposta", local: null, inicio: new Date("2026-11-03T13:00:00.000Z"), duracaoMin: 45, convidado: "ana@reis.com.br", cliente: "Reis Engenharia", criarMeet: true, pedido: "joe-1" });
  assert.deepEqual(ev.start, { dateTime: "2026-11-03T13:00:00.000Z", timeZone: "America/Sao_Paulo" });
  assert.deepEqual(ev.end, { dateTime: "2026-11-03T13:45:00.000Z", timeZone: "America/Sao_Paulo" });
  assert.deepEqual(ev.attendees, [{ email: "ana@reis.com.br" }]);
  assert.deepEqual(ev.conferenceData, { createRequest: { requestId: "joe-1", conferenceSolutionKey: { type: "hangoutsMeet" } } });
  assert.equal(ev.description, "Levar a proposta\n\nCliente: Reis Engenharia\n\nAgendado pelo JOE.");
  assert.equal("location" in ev, false);
  assert.equal(duracaoValida(5), 60); assert.equal(duracaoValida(90), 90);
  assert.equal(meetDoEvento({ hangoutLink: "https://meet.google.com/abc-defg-hij" }), "https://meet.google.com/abc-defg-hij");
  assert.equal(meetDoEvento({ conferenceData: { entryPoints: [{ entryPointType: "phone", uri: "tel:+1" }, { entryPointType: "video", uri: "https://meet.google.com/xyz-abcd-efg" }] } }), "https://meet.google.com/xyz-abcd-efg");
  assert.equal(meetDoEvento({ hangoutLink: "https://evil.com/x" }), null);
});

test("os erros do Google viram frase de gente", () => {
  assert.match(mensagemDoErroDoGoogle(400, { error: "invalid_grant" }), /Conecte o Google Agenda de novo/);
  assert.match(mensagemDoErroDoGoogle(403, {}), /permissão/);
  assert.equal(mensagemDoErroDoGoogle(400, { error: { message: "Invalid attendee email." } }), "O Google recusou: Invalid attendee email.");
});
