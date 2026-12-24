import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizarEmail, ehEmailDeSistema, novoToken, hashDoToken, tokenComFormatoValido, validoAte, enderecoDoLink,
  linkDeRedefinicao, emailDeRedefinicao, Limitador, RESPOSTA_GENERICA, textoDoPedido, VALIDADE_MINUTOS, ENDERECO_PADRAO,
} from "./esqueci-senha.ts";

test("o e-mail é comparado como o login guarda: sem espaço, minúsculo; o que não parece e-mail é recusado", () => {
  assert.equal(normalizarEmail("  Leandro@Outlook.COM "), "leandro@outlook.com");
  for (const ruim of ["", "leandro", "a@b", "a b@c.com", "@x.com", 42, null, undefined, `${"a".repeat(250)}@x.com`]) {
    assert.equal(normalizarEmail(ruim), null, String(ruim));
  }
});

test("as contas de sistema do seed nunca recebem link, em qualquer caixa", () => {
  for (const e of ["admin@joeapp.com", "ADMIN@b2bapp.com", " admin@ialead.com"]) assert.equal(ehEmailDeSistema(e), true, e);
  assert.equal(ehEmailDeSistema("leandromagalhaesrc@outlook.com"), false);
  assert.equal(ehEmailDeSistema("admin@joeapp.com.br"), false, "o domínio de verdade é outro");
});

test("o token: 43 caracteres base64url, diferente a cada pedido, e o banco guarda só o SHA-256", () => {
  const a = novoToken(), b = novoToken();
  assert.match(a.token, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a.token, b.token);
  assert.equal(a.hash, hashDoToken(a.token));
  assert.match(a.hash, /^[0-9a-f]{64}$/);
  assert.notEqual(a.hash, a.token);
  assert.equal(tokenComFormatoValido(a.token), true);
  for (const ruim of ["", "curto", a.token + "x", a.token.slice(1) + "=", "../../etc", null, 3]) {
    assert.equal(tokenComFormatoValido(ruim), false, String(ruim));
  }
});

test("o link vale por 30 minutos", () => {
  const agora = new Date("2026-09-25T12:00:00Z");
  assert.equal(validoAte(agora).toISOString(), "2026-09-25T12:30:00.000Z");
  assert.equal(VALIDADE_MINUTOS, 30);
});

test("o endereço do link nunca vem do navegador: APP_URL, o host do JOE, uma máquina local, ou o endereço oficial", () => {
  assert.equal(enderecoDoLink({ appUrl: "https://crm.cliente.com.br/", host: "evil.com" }), "https://crm.cliente.com.br");
  assert.equal(enderecoDoLink({ host: "joeapp.com.br", protocolo: "http" }), "https://joeapp.com.br", "atrás do proxy o protocolo chega http");
  assert.equal(enderecoDoLink({ host: "www.joeapp.com.br" }), "https://www.joeapp.com.br");
  assert.equal(enderecoDoLink({ host: "127.0.0.1:5173", protocolo: "http" }), "http://127.0.0.1:5173");
  assert.equal(enderecoDoLink({ host: "localhost:3000" }), "http://localhost:3000");
  for (const host of ["evil.com", "joeapp.com.br.evil.com", "joeapp.com.br@evil.com", "", null]) {
    assert.equal(enderecoDoLink({ host }), ENDERECO_PADRAO, String(host));
  }
  for (const appUrl of ["javascript:alert(1)", "https://evil.com/path", "https://a b.com", "ftp://x.com"]) {
    assert.equal(enderecoDoLink({ appUrl, host: "joeapp.com.br" }), "https://joeapp.com.br", appUrl);
  }
});

test("o token vai no fragmento (#), que o navegador não manda ao servidor", () => {
  assert.equal(linkDeRedefinicao("https://joeapp.com.br/", "T".repeat(43)), `https://joeapp.com.br/login#redefinir=${"T".repeat(43)}`);
});

test("o e-mail: primeiro nome, o link, a validade, e HTML escapado", () => {
  const m = emailDeRedefinicao({ nome: "Carlos <b>Souza</b>", email: "carlos@acme.teste", link: "https://joeapp.com.br/#redefinir=abc" });
  assert.equal(m.subject, "Crie uma senha nova no JOE");
  assert.match(m.text, /^Olá, Carlos!/);
  assert.ok(m.text.includes("https://joeapp.com.br/#redefinir=abc") && m.text.includes("30 minutos"));
  assert.ok(m.html.includes('href="https://joeapp.com.br/#redefinir=abc"'));
  assert.equal(m.html.includes("<b>"), false, "o nome entrou como HTML");
  assert.match(m.text, /ignore este e-mail: a sua senha atual continua valendo/);
});

test("limite por janela deslizante: 3 em 15 minutos por chave, e a janela anda", () => {
  const l = new Limitador(3, 15 * 60_000);
  const t0 = 1_000_000;
  assert.deepEqual([1, 2, 3, 4].map((i) => l.permite("a@x.com", t0 + i)), [true, true, true, false]);
  assert.equal(l.permite("b@x.com", t0 + 5), true, "uma chave não gasta o limite da outra");
  assert.equal(l.permite("a@x.com", t0 + 15 * 60_000 + 2), true, "passou a janela, libera");
});

test("a resposta é uma só, e o texto da auditoria diz o que houve", () => {
  assert.match(RESPOSTA_GENERICA, /^Se esse e-mail tiver uma conta no JOE/);
  assert.equal(textoDoPedido("a@b.com", "enviado"), "Pedido de senha nova: a@b.com (link enviado por e-mail)");
  assert.match(textoDoPedido("a@b.com", "sem-email"), /chamado aberto para o suporte/);
  assert.match(textoDoPedido("a@b.com", "sistema"), /conta de sistema: link não enviado/);
});
