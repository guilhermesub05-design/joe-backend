import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  telefoneCanonico, telefoneParaEnvio, formasDoTelefone, lerCredenciais, assinaturaConfere, desafioDaVerificacao, lerAviso,
  dentroDaJanela, corpoDeTexto, corpoDeModelo, corpoDeBotoes, corpoDeMidia, corpoDeDigitando, variaveisDoCorpo, lerModelos,
  serveDeAbertura, variaveisDaAbertura, mensagemDoErroDaMeta, novaChaveDoAviso, novoTokenDeVerificacao,
} from "./whatsapp-oficial-regras.ts";

test("telefone: o nono dígito do celular brasileiro, o 55 que faltava, as duas formas para achar a conversa", () => {
  assert.equal(telefoneCanonico("553187185555"), "5531987185555", "wa_id antigo, sem o 9");
  assert.equal(telefoneCanonico("553132185555"), "553132185555", "fixo (começa com 3) fica como está");
  assert.equal(telefoneCanonico("5531987185555"), "5531987185555");
  assert.equal(telefoneCanonico("14155550123"), "14155550123", "outro país: não mexe");
  assert.equal(telefoneParaEnvio("(31) 98718-5555"), "5531987185555");
  assert.equal(telefoneParaEnvio("5531987185555@s.whatsapp.net"), "5531987185555");
  assert.deepEqual(formasDoTelefone("553187185555"), ["5531987185555", "553187185555"]);
  assert.deepEqual(formasDoTelefone("14155550123"), ["14155550123"]);
});

test("credenciais: IDs só com números, token inteiro, chave secreta de 32; vazio mantém o que já está guardado", () => {
  const bom = { phone_number_id: "109876543210987", waba_id: "102938475610293", token: "EAAG" + "x".repeat(60), app_secret: "0123456789abcdef0123456789ABCDEF" };
  const r = lerCredenciais(bom, { token: false, appSecret: false });
  assert.ok(r.ok && r.c.appSecret === "0123456789abcdef0123456789abcdef" && r.c.phoneNumberId === "109876543210987");
  assert.equal(lerCredenciais({ ...bom, phone_number_id: "12" }, { token: false, appSecret: false }).ok, false);
  assert.equal(lerCredenciais({ ...bom, token: "curto" }, { token: false, appSecret: false }).ok, false);
  assert.equal(lerCredenciais({ ...bom, app_secret: "xyz" }, { token: false, appSecret: false }).ok, false);
  assert.equal(lerCredenciais({ ...bom, token: "", app_secret: "" }, { token: false, appSecret: false }).ok, false, "a primeira vez pede os dois");
  const mantem = lerCredenciais({ ...bom, token: "", app_secret: "" }, { token: true, appSecret: true });
  assert.ok(mantem.ok && mantem.c.token === null && mantem.c.appSecret === null);
  assert.match(novaChaveDoAviso(), /^[A-Za-z0-9_-]{24}$/);
  assert.match(novoTokenDeVerificacao(), /^[0-9a-f]{32}$/);
});

test("o aviso: assinatura HMAC-SHA256 com a chave do app; a verificação do endereço devolve o desafio", () => {
  const corpo = Buffer.from('{"object":"whatsapp_business_account"}');
  const segredo = "0123456789abcdef0123456789abcdef";
  const assinatura = "sha256=" + createHmac("sha256", segredo).update(corpo).digest("hex");
  assert.equal(assinaturaConfere(corpo, assinatura, segredo), true);
  assert.equal(assinaturaConfere(corpo, assinatura, "f".repeat(32)), false, "outra chave");
  assert.equal(assinaturaConfere(Buffer.from(corpo.toString() + " "), assinatura, segredo), false, "corpo mexido");
  assert.equal(assinaturaConfere(corpo, undefined, segredo), false);
  assert.equal(assinaturaConfere(corpo, "sha256=zz", segredo), false);
  assert.equal(desafioDaVerificacao({ "hub.mode": "subscribe", "hub.verify_token": "abc", "hub.challenge": "123" }, "abc"), "123");
  assert.equal(desafioDaVerificacao({ "hub.mode": "subscribe", "hub.verify_token": "errado", "hub.challenge": "123" }, "abc"), null);
  assert.equal(desafioDaVerificacao({ "hub.mode": "unsubscribe", "hub.verify_token": "abc", "hub.challenge": "123" }, "abc"), null);
});

test("ler o aviso: texto, botão, áudio e imagem viram texto; a reação fica de fora; as situações em português", () => {
  const v = {
    object: "whatsapp_business_account",
    entry: [{ id: "WABA", changes: [{ field: "messages", value: {
      messaging_product: "whatsapp", metadata: { display_phone_number: "5531999990000", phone_number_id: "PNID" },
      contacts: [{ profile: { name: "Ana Lima" }, wa_id: "553187185555" }],
      messages: [
        { from: "553187185555", id: "wamid.1", timestamp: "1761200000", type: "text", text: { body: "Oi, quero saber o preço" } },
        { from: "553187185555", id: "wamid.2", timestamp: "1761200001", type: "interactive", interactive: { type: "button_reply", button_reply: { id: "op0", title: "Sim" } } },
        { from: "553187185555", id: "wamid.3", timestamp: "1761200002", type: "audio", audio: { id: "MID", mime_type: "audio/ogg" } },
        { from: "553187185555", id: "wamid.4", timestamp: "1761200003", type: "reaction", reaction: { message_id: "wamid.1", emoji: "👍" } },
        { from: "553187185555", id: "wamid.5", timestamp: "1761200004", type: "button", button: { text: "Quero falar", payload: "x" } },
      ],
      statuses: [{ id: "wamid.out", status: "failed", recipient_id: "553187185555", errors: [{ code: 131047, title: "Re-engagement message" }] }, { id: "wamid.out2", status: "delivered" }],
    } }] }],
  };
  const [a] = lerAviso(v);
  assert.equal(a?.phoneNumberId, "PNID");
  assert.deepEqual(a?.entradas.map((e) => [e.telefone, e.nome, e.tipo, e.texto]), [
    ["5531987185555", "Ana Lima", "texto", "Oi, quero saber o preço"],
    ["5531987185555", "Ana Lima", "botao", "Sim"],
    ["5531987185555", "Ana Lima", "audio", "🎤 Áudio"],
    ["5531987185555", "Ana Lima", "botao", "Quero falar"],
  ]);
  assert.equal(a?.entradas[0]?.em.getTime(), 1761200000000);
  assert.deepEqual(a?.situacoes.map((s) => [s.wamid, s.status]), [["wamid.out", "falhou"], ["wamid.out2", "entregue"]]);
  assert.match(a?.situacoes[0]?.erro ?? "", /24 h/);
  assert.deepEqual(lerAviso({ object: "page", entry: [] }), []);
  assert.deepEqual(lerAviso(null), []);
});

test("a janela de 24 h", () => {
  const agora = new Date("2026-10-24T12:00:00Z");
  assert.equal(dentroDaJanela(new Date("2026-10-23T12:30:00Z"), agora), true);
  assert.equal(dentroDaJanela(new Date("2026-10-23T11:59:00Z"), agora), false);
  assert.equal(dentroDaJanela(null, agora), false);
});

test("os corpos: texto, modelo (com e sem variável), botões (até 3, até 20 letras), mídia e o digitando", () => {
  assert.deepEqual(corpoDeTexto("5531987185555", "Olá"), { messaging_product: "whatsapp", recipient_type: "individual", to: "5531987185555", type: "text", text: { preview_url: false, body: "Olá" } });
  assert.deepEqual(corpoDeModelo("55", "abertura", "pt_BR", ["Ana"]).template, { name: "abertura", language: { code: "pt_BR" }, components: [{ type: "body", parameters: [{ type: "text", text: "Ana" }] }] });
  assert.deepEqual(corpoDeModelo("55", "hello_world", "en_US", []).template, { name: "hello_world", language: { code: "en_US" } });
  const b = corpoDeBotoes("55", "Quer agendar?", [{ id: "op0", label: "Sim" }, { id: "op1", label: "Não" }]);
  assert.deepEqual(b?.interactive.action.buttons, [{ type: "reply", reply: { id: "op0", title: "Sim" } }, { type: "reply", reply: { id: "op1", title: "Não" } }]);
  assert.equal(corpoDeBotoes("55", "x", [1, 2, 3, 4].map((i) => ({ id: `op${i}`, label: `Opção ${i}` }))), null, "4 botões: vai como texto");
  assert.equal(corpoDeBotoes("55", "x", [{ id: "a", label: "Um rótulo grande demais para botão" }]), null);
  assert.deepEqual(corpoDeMidia("55", "audio", "MID"), { messaging_product: "whatsapp", recipient_type: "individual", to: "55", type: "audio", audio: { id: "MID" } });
  assert.deepEqual((corpoDeMidia("55", "image", "MID", "Logo") as Record<string, unknown>).image, { id: "MID", caption: "Logo" });
  assert.deepEqual(corpoDeDigitando("wamid.1"), { messaging_product: "whatsapp", status: "read", message_id: "wamid.1", typing_indicator: { type: "text" } });
});

test("os modelos: as variáveis do corpo, o que serve de abertura e o primeiro nome", () => {
  assert.equal(variaveisDoCorpo("Olá {{1}}, aqui é da {{2}}. {{1}}"), 2);
  assert.equal(variaveisDoCorpo("Sem variável"), 0);
  const ms = lerModelos({ data: [
    { name: "abertura", language: "pt_BR", status: "APPROVED", category: "MARKETING", components: [{ type: "HEADER", text: "x" }, { type: "BODY", text: "Olá {{1}}! Podemos conversar?" }] },
    { name: "pendente", language: "pt_BR", status: "PENDING", components: [{ type: "BODY", text: "Oi" }] },
    { name: "duas", language: "pt_BR", status: "APPROVED", components: [{ type: "BODY", text: "{{1}} e {{2}}" }] },
  ] });
  assert.deepEqual(ms.map((m) => [m.nome, m.variaveis, serveDeAbertura(m)]), [["abertura", 1, true], ["pendente", 0, false], ["duas", 2, false]]);
  assert.deepEqual(variaveisDaAbertura(1, "Ana Lima"), ["Ana"]);
  assert.deepEqual(variaveisDaAbertura(1, "+55 31 9..."), ["tudo bem"]);
  assert.deepEqual(variaveisDaAbertura(0, "Ana"), []);
});

test("os erros da Meta em português", () => {
  assert.match(mensagemDoErroDaMeta(131047, ""), /24 h/);
  assert.match(mensagemDoErroDaMeta(190, ""), /token/);
  assert.match(mensagemDoErroDaMeta(132001, ""), /modelo/);
  assert.match(mensagemDoErroDaMeta(999, "Algo"), /A Meta recusou: Algo \(código 999\)/);
});

test("issue #6: modelo novo pelo JOE — nome normalizado, variáveis em ordem e com exemplo", async () => {
  const { lerNovoModelo } = await import("./whatsapp-oficial-regras.ts");
  const ok = lerNovoModelo({ nome: "Lembrete de Reunião", categoria: "utility", texto: "Olá {{1}}, sua reunião é amanhã às {{2}}.", exemplos: ["Ana", "10h"] });
  assert.ok(ok.ok);
  if (ok.ok) { assert.equal(ok.m.name, "lembrete_de_reuniao"); assert.equal(ok.m.category, "UTILITY"); assert.deepEqual(ok.m.components[0].example, { body_text: [["Ana", "10h"]] }); }
  assert.equal(lerNovoModelo({ nome: "x1", categoria: "MARKETING", texto: "Oi {{2}} tudo bem" }).ok, false, "falta a {{1}}");
  assert.equal(lerNovoModelo({ nome: "abc", categoria: "MARKETING", texto: "Oi {{1}} tudo bem" }).ok, false, "sem exemplo");
  assert.equal(lerNovoModelo({ nome: "abc", categoria: "AUTENTICACAO", texto: "Oi tudo bem" }).ok, false);
  assert.equal(lerNovoModelo({ nome: "abc", categoria: "MARKETING", texto: "Oi tudo {{1}}", exemplos: ["a"] }).ok, false, "termina com variável");
});

test("issue #6: Embedded Signup só liga com as três chaves do app da Meta", async () => {
  const { configDoEmbedded } = await import("./whatsapp-oficial-regras.ts");
  assert.equal(configDoEmbedded({}).ligado, false);
  assert.equal(configDoEmbedded({ META_APP_ID: "1", META_ES_CONFIG_ID: "2" }).ligado, false);
  assert.deepEqual(configDoEmbedded({ META_APP_ID: "1", META_ES_CONFIG_ID: "2", META_APP_SECRET: "s" }), { ligado: true, appId: "1", configId: "2" });
});

