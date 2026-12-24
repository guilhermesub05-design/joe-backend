import { test } from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createPublicKey, createVerify, hkdfSync } from "node:crypto";
import {
  b64u, deB64u, cifrarWebPush, novaChaveVapid, cabecalhoVapid, enderecoDePushPermitido, lerAssinaturaWeb, lerTokenApns, rotuloDoAparelho,
  mesmoNumero, ultimos8, desfechoWeb, desfechoApns, lerPreferencias, mudarPreferencias, categoriaDoTipo, quemRecebe, dadosDoTipo, urlDoAviso,
  podeAvisar, resumoDaMensagem, cargaWeb, cargaApns, jwtApns, lerTeamId,
} from "./push-regras.ts";

// O exemplo do RFC 8291 (Apêndice A): com a mesma chave efêmera e o mesmo sal,
// a cifra tem de sair byte a byte igual — é a prova de que o navegador lê.
const RFC = {
  texto: "When I grow up, I want to be a watermelon",
  asPrivada: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  uaPublica: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  sal: "DGv6ra1nlYgDCS1FRnbzlw",
  mensagem: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml" + "mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT" + "pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

test("a cifra do Web Push reproduz o exemplo do RFC 8291", () => {
  const corpo = cifrarWebPush({ p256dh: RFC.uaPublica, auth: RFC.auth, texto: RFC.texto, efemera: deB64u(RFC.asPrivada), sal: deB64u(RFC.sal) });
  assert.equal(b64u(corpo), RFC.mensagem);
});

// O lado do navegador, para conferir a volta com chaves sorteadas.
function decifrar(corpo: Buffer, uaPrivada: Buffer, uaPublica: Buffer, auth: Buffer): string {
  const sal = corpo.subarray(0, 16), idlen = corpo[20]!, asPublica = corpo.subarray(21, 21 + idlen), resto = corpo.subarray(21 + idlen);
  const ecdh = createECDH("prime256v1"); ecdh.setPrivateKey(uaPrivada);
  const segredo = ecdh.computeSecret(asPublica);
  const ikm = Buffer.from(hkdfSync("sha256", segredo, auth, Buffer.concat([Buffer.from("WebPush: info\0"), uaPublica, asPublica]), 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, sal, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, sal, Buffer.from("Content-Encoding: nonce\0"), 12));
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(resto.subarray(resto.length - 16));
  const claro = Buffer.concat([d.update(resto.subarray(0, resto.length - 16)), d.final()]);
  assert.equal(claro[claro.length - 1], 2, "o delimitador do último registro");
  return claro.subarray(0, claro.length - 1).toString("utf8");
}

test("a cifra vai e volta com chaves sorteadas (o aviso em português, com acento)", () => {
  const ua = createECDH("prime256v1"); ua.generateKeys();
  const auth = Buffer.from("0123456789abcdef");
  const texto = JSON.stringify({ titulo: "Lead novo do site", texto: "João · Padaria São José" });
  const corpo = cifrarWebPush({ p256dh: b64u(ua.getPublicKey()), auth: b64u(auth), texto });
  assert.equal(decifrar(corpo, ua.getPrivateKey(), ua.getPublicKey(), auth), texto);
  assert.equal(corpo.readUInt32BE(16), 4096);
});

test("VAPID: o token assinado pelo JOE, com o público certo e a chave pública junto", () => {
  const c = novaChaveVapid();
  assert.equal(deB64u(c.publica).length, 65);
  const h = cabecalhoVapid({ endpoint: "https://fcm.googleapis.com/fcm/send/abc", publica: c.publica, privada: c.privada, contato: "https://joeapp.com.br", agora: new Date(1_800_000_000_000) });
  const m = /^vapid t=([^,]+), k=(.+)$/.exec(h);
  assert.ok(m);
  assert.equal(m![2], c.publica);
  const [cab, carga, ass] = m![1]!.split(".");
  const dados = JSON.parse(deB64u(carga!).toString());
  assert.deepEqual(dados, { aud: "https://fcm.googleapis.com", exp: 1_800_000_000 + 12 * 3600, sub: "https://joeapp.com.br" });
  assert.equal(JSON.parse(deB64u(cab!).toString()).alg, "ES256");
  const pub = deB64u(c.publica);
  const chave = createPublicKey({ key: { kty: "EC", crv: "P-256", x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)) }, format: "jwk" });
  const v = createVerify("SHA256"); v.update(`${cab}.${carga}`);
  assert.ok(v.verify({ key: chave, dsaEncoding: "ieee-p1363" }, deB64u(ass!)));
});

test("APNs: o token do JOE para a Apple (kid, iss, iat) e o Team ID", () => {
  const c = novaChaveVapid();
  const t = jwtApns({ teamId: "ABCDE12345", keyId: "KEY1234567", chave: c.privada, agora: new Date(1_800_000_000_000) });
  const [cab, carga] = t.split(".");
  assert.deepEqual(JSON.parse(deB64u(cab!).toString()), { alg: "ES256", kid: "KEY1234567" });
  assert.deepEqual(JSON.parse(deB64u(carga!).toString()), { iss: "ABCDE12345", iat: 1_800_000_000 });
  assert.equal(lerTeamId(" abcde12345 "), "ABCDE12345");
  assert.equal(lerTeamId("curto"), null);
});

test("só os serviços de push conhecidos (nada de rede interna); o de teste só quando ligado", () => {
  assert.ok(enderecoDePushPermitido("https://fcm.googleapis.com/fcm/send/x"));
  assert.ok(enderecoDePushPermitido("https://updates.push.services.mozilla.com/wpush/v2/x"));
  assert.ok(enderecoDePushPermitido("https://web.push.apple.com/QG"));
  assert.ok(enderecoDePushPermitido("https://wns2-bl2p.notify.windows.com/w/?token=x"));
  assert.ok(!enderecoDePushPermitido("http://fcm.googleapis.com/fcm/send/x"));
  assert.ok(!enderecoDePushPermitido("https://169.254.169.254/latest"));
  assert.ok(!enderecoDePushPermitido("https://fcm.googleapis.com.mal.com/x"));
  assert.ok(!enderecoDePushPermitido("https://user:pw@fcm.googleapis.com/x"));
  assert.ok(!enderecoDePushPermitido("http://127.0.0.1:2670/x"));
  assert.ok(enderecoDePushPermitido("http://127.0.0.1:2670/x", "http://127.0.0.1:2670/"));
});

test("a assinatura do navegador conferida; o token do iPhone; o rótulo do aparelho", () => {
  const ua = createECDH("prime256v1"); ua.generateKeys();
  const ok = lerAssinaturaWeb({ endpoint: "https://fcm.googleapis.com/fcm/send/a", keys: { p256dh: b64u(ua.getPublicKey()), auth: b64u(Buffer.alloc(16, 1)) } });
  assert.ok(ok.ok);
  assert.ok(!lerAssinaturaWeb({ endpoint: "https://fcm.googleapis.com/fcm/send/a", keys: { p256dh: "curta", auth: b64u(Buffer.alloc(16)) } }).ok);
  assert.ok(!lerAssinaturaWeb({ endpoint: "https://exemplo.com/a", keys: { p256dh: b64u(ua.getPublicKey()), auth: b64u(Buffer.alloc(16)) } }).ok);
  assert.equal(lerTokenApns("A".repeat(64)), "a".repeat(64));
  assert.equal(lerTokenApns("<" + "0f".repeat(32) + ">"), "0f".repeat(32));
  assert.equal(lerTokenApns("xyz"), null);
  assert.equal(rotuloDoAparelho("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36"), "Chrome no Windows");
  assert.equal(rotuloDoAparelho("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/141.0 Mobile Safari/537.36"), "Chrome no Android");
  assert.equal(rotuloDoAparelho("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15"), "Safari no Mac");
  assert.equal(rotuloDoAparelho("qualquer", "iPhone"), "iPhone");
});

test("o mesmo telefone com ou sem 55 e o nono dígito; os 8 últimos para o filtro", () => {
  assert.ok(mesmoNumero("5531991727502", "(31) 99172-7502"));
  assert.ok(mesmoNumero("553191727502", "31 99172-7502"));
  assert.ok(mesmoNumero("+55 31 9172-7502", "31991727502"));
  assert.ok(!mesmoNumero("5531991727502", "5521991727502"));
  assert.ok(!mesmoNumero("", "31991727502"));
  assert.equal(ultimos8("+55 (31) 99172-7502"), "91727502");
});

test("o que fazer com o aparelho depois de cada resposta", () => {
  assert.equal(desfechoWeb(201), "ok");
  assert.equal(desfechoWeb(410), "remover");
  assert.equal(desfechoWeb(404), "remover");
  assert.equal(desfechoWeb(403), "chave");
  assert.equal(desfechoWeb(500), "falha");
  assert.equal(desfechoApns(200, null, null), "ok");
  assert.equal(desfechoApns(410, "Unregistered", "production"), "remover");
  assert.equal(desfechoApns(400, "BadDeviceToken", "production"), "sandbox");
  assert.equal(desfechoApns(400, "BadDeviceToken", "sandbox"), "remover");
  assert.equal(desfechoApns(403, "InvalidProviderToken", null), "chave");
  assert.equal(desfechoApns(429, "TooManyRequests", null), "falha");
});

test("as preferências (o que faltar vale ligado), as categorias e quem recebe", () => {
  assert.deepEqual(lerPreferencias(null), { leads: true, whatsapp: true, agenda: true, propostas: true, avisos: true });
  assert.deepEqual(mudarPreferencias({ whatsapp: false }, { agenda: false, xis: false, leads: "nao" }), { leads: true, whatsapp: false, agenda: false, propostas: true, avisos: true });
  assert.equal(categoriaDoTipo("lead_novo"), "leads");
  assert.equal(categoriaDoTipo("funil_handoff"), "leads");
  assert.equal(categoriaDoTipo("reuniao"), "agenda");
  assert.equal(categoriaDoTipo("proposta_aberta"), "propostas");
  assert.equal(categoriaDoTipo("proposta_aceita"), "propostas");
  assert.equal(categoriaDoTipo("whatsapp"), "whatsapp");
  assert.equal(categoriaDoTipo("upgrade"), "avisos");
  assert.deepEqual(quemRecebe({ sellerId: 7, paraDiretoria: false }), { modo: "vendedor", sellerId: 7 });
  assert.deepEqual(quemRecebe({ sellerId: null, paraDiretoria: false }), { modo: "gestao" });
  assert.deepEqual(quemRecebe({ sellerId: 7, paraDiretoria: true }), { modo: "diretoria" });
});

test("para onde o aviso leva; o texto curto; a carga do navegador e a do iPhone", () => {
  assert.deepEqual(dadosDoTipo("reuniao", null), { aba: "agenda" });
  assert.deepEqual(dadosDoTipo("lead_novo", { lead: 9 }), { lead: 9, aba: "kanban" });
  assert.deepEqual(dadosDoTipo("info", { aba: "planos" }), { aba: "planos" });
  assert.equal(urlDoAviso({ aba: "whatsapp", conversa: "5531991727502@s.whatsapp.net" }), "/app?aba=whatsapp&conversa=5531991727502%40s.whatsapp.net");
  assert.equal(urlDoAviso({ aba: "x<script>" }), "/app");
  assert.equal(resumoDaMensagem("", "audio"), "🎤 Áudio");
  assert.equal(resumoDaMensagem("  oi   tudo bem? ", null), "oi tudo bem?");
  const w = JSON.parse(cargaWeb({ titulo: "T", texto: "x".repeat(400), dados: { aba: "kanban", lead: 3 } }));
  assert.equal(w.texto.length, 180);
  assert.equal(w.url, "/app?aba=kanban&lead=3");
  const a = JSON.parse(cargaApns({ titulo: "T", texto: "corpo", dados: { aba: "agenda" } }, "agenda"));
  assert.deepEqual(a.aps.alert, { title: "T", body: "corpo" });
  assert.equal(a.aps["thread-id"], "agenda");
  assert.equal(a.url, "/app?aba=agenda");
});

test("um aviso por conversa a cada janela", () => {
  const m = new Map<string, number>();
  assert.ok(podeAvisar(m, "u1:5531", 1000, 180_000));
  assert.ok(!podeAvisar(m, "u1:5531", 60_000, 180_000));
  assert.ok(podeAvisar(m, "u2:5531", 60_000, 180_000));
  assert.ok(podeAvisar(m, "u1:5531", 182_000, 180_000));
});
