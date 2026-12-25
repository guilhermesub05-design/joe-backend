import { test } from "node:test";
import assert from "node:assert/strict";
import { linkDeDesligar, emailMascarado, mensagemDoEnvio, emailDeDesligar } from "./perdi-o-celular-regras.ts";

test("o link do e-mail leva o token no fragmento, na tela de entrar", () => {
  assert.equal(linkDeDesligar("https://joeapp.com.br/", "abc"), "https://joeapp.com.br/login#desligar2fa=abc");
});

test("o e-mail aparece mascarado na tela", () => {
  assert.equal(emailMascarado("leandro@outlook.com"), "l•••••o@outlook.com");
  assert.equal(emailMascarado("ab@x.com"), "a•@x.com");
  assert.equal(emailMascarado("muitoslongonomeaqui@empresa.com.br"), "m••••••i@empresa.com.br");
  assert.equal(emailMascarado("sem-arroba"), "o e-mail da conta");
  assert.match(mensagemDoEnvio("leandro@outlook.com"), /l•••••o@outlook\.com.*30 minutos/);
});

test("o e-mail traz o link, o prazo e o aviso para quem não pediu, sem HTML injetado pelo nome", () => {
  const m = emailDeDesligar({ nome: "<b>Rita</b> Souza", email: "rita@x.com", link: "https://joeapp.com.br/login#desligar2fa=T" });
  assert.match(m.subject, /Desligar a verificação/);
  assert.match(m.text, /login#desligar2fa=T/);
  assert.match(m.text, /30 minutos/);
  assert.match(m.text, /Se não foi você/);
  assert.ok(!m.html.includes("<b>Rita</b>"));
  assert.match(m.html, /Desligar a verificação<\/a>/);
});
