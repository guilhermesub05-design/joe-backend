import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  conviteValidoAte, linkDoConvite, situacaoDoConvite, lerSenhaDoConvite, emailDeConvite, mensagemDoConvite,
  novoToken, tokenComFormatoValido, hashDoToken, VALIDADE_CONVITE_HORAS, CONVITE_INVALIDO,
} from "./convite.ts";

describe("o token e o link", () => {
  test("o convite vale 48 horas", () => {
    const agora = new Date("2026-10-01T12:00:00Z");
    assert.equal(VALIDADE_CONVITE_HORAS, 48);
    assert.equal(conviteValidoAte(agora).toISOString(), "2026-10-03T12:00:00.000Z");
  });

  test("o token vai no fragmento do link, nunca no caminho nem na consulta", () => {
    const { token } = novoToken();
    const link = linkDoConvite("https://joeapp.com.br/", token);
    assert.equal(link, `https://joeapp.com.br/login#convite=${token}`);
    assert.equal(new URL(link).search, "");
    assert.equal(new URL(link).pathname, "/login");
  });

  test("o banco guarda o hash, e o hash não é o token", () => {
    const { token, hash } = novoToken();
    assert.ok(tokenComFormatoValido(token));
    assert.equal(hash, hashDoToken(token));
    assert.notEqual(hash, token);
    assert.equal(hash.length, 64);
  });

  test("dois convites nunca saem com o mesmo token", () => {
    const vistos = new Set(Array.from({ length: 200 }, () => novoToken().token));
    assert.equal(vistos.size, 200);
  });
});

describe("em que pé está o convite", () => {
  const agora = new Date("2026-10-01T12:00:00Z");
  test("sem data, não há convite: a conta já foi ativada (ou nasceu com senha)", () => {
    assert.equal(situacaoDoConvite({ conviteExpiraEm: null }, agora), null);
  });
  test("dentro do prazo, pendente; depois, expirado", () => {
    assert.equal(situacaoDoConvite({ conviteExpiraEm: new Date("2026-10-02T12:00:00Z") }, agora), "pendente");
    assert.equal(situacaoDoConvite({ conviteExpiraEm: "2026-09-30T12:00:00Z" }, agora), "expirado");
  });
  test("a mensagem de convite inválido diz o que fazer", () => {
    assert.match(CONVITE_INVALIDO, /48 horas/);
    assert.match(CONVITE_INVALIDO, /reenviar/);
  });
});

describe("a senha que a pessoa cria", () => {
  test("oito caracteres, com letras e números", () => {
    assert.equal(lerSenhaDoConvite("abc12345").ok, true);
    assert.equal(lerSenhaDoConvite("Ação2026!").ok, true);
  });
  test("curta, só letras, só números, vazia ou enorme não passa — e o motivo diz qual", () => {
    for (const [senha, motivo] of [
      ["abc123", /pelo menos 8/], ["abcdefgh", /letras e números/], ["12345678", /letras e números/],
      ["", /Crie/], [undefined, /Crie/], ["a1".repeat(80), /no máximo/], ["        ", /pelo menos 8/],
    ] as const) {
      const r = lerSenhaDoConvite(senha);
      assert.equal(r.ok, false, String(senha));
      assert.match((r as { erro: string }).erro, motivo, String(senha));
    }
  });
});

describe("o e-mail", () => {
  const base = { nome: "Cláudio Souza", email: "claudio@demo.joe", empresa: "Acme", papel: "gestor", convidante: "Roberto", link: "https://joeapp.com.br/#convite=abc" };
  test("diz quem convidou, para qual empresa, o que a pessoa vai fazer e traz o botão", () => {
    const e = emailDeConvite(base);
    assert.equal(e.subject, "Você foi convidado para a equipe da Acme no JOE");
    assert.match(e.text, /Olá, Cláudio!/);
    assert.match(e.text, /Roberto convidou você para gerir a equipe de vendas da Acme/);
    assert.match(e.html, /Ativar meu acesso/);
    assert.match(e.html, /href="https:\/\/joeapp\.com\.br\/#convite=abc"/);
    assert.match(e.text, /48 horas/);
  });
  test("nada do que vem do cadastro vira HTML", () => {
    const e = emailDeConvite({ ...base, nome: "<b>Eva</b>", empresa: "Acme <script>x</script>", convidante: "\"Rob\" & cia" });
    assert.doesNotMatch(e.html, /<script>|<b>Eva/);
    assert.match(e.html, /&lt;script&gt;/);
    assert.match(e.html, /&quot;Rob&quot; &amp; cia/);
  });
  test("o vendedor e o diretor ganham a frase do papel deles", () => {
    assert.match(emailDeConvite({ ...base, papel: "vendedor" }).text, /vender com a equipe da Acme/);
    assert.match(emailDeConvite({ ...base, papel: "diretor" }).text, /dirigir a operação comercial da Acme/);
  });
  test("a mensagem de WhatsApp leva o link e o prazo", () => {
    const m = mensagemDoConvite({ nome: "Cláudio Souza", empresa: "Acme", link: base.link });
    assert.match(m, /^Olá, Cláudio!/);
    assert.ok(m.includes(base.link));
    assert.match(m, /48h/);
  });
});
