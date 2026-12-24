import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSign, verify, generateKeyPairSync } from "node:crypto";
import {
  conferirJwsDaApple, estadoDaAssinaturaApple, itemDoStatus, jwtDaApple, lerAvisoDaApple, lerBundle, lerChaveP8, lerIssuer, lerKeyId,
  mesmoToken, tokenDaEmpresa, transacaoValida, RAIZ_APPLE_G3_SHA256,
} from "./loja-apple-regras.ts";

// Uma cadeia inventada SÓ PARA TESTE (raiz → intermediário → folha, com os OIDs da App Store).
const C = JSON.parse(readFileSync(new URL("./loja-apple-teste.json", import.meta.url), "utf8")) as { folha: string; meio: string; raiz: string; raizSha256: string; chaveFolha: string };
const b64u = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
function jws(carga: Record<string, unknown>, x5c = [C.folha, C.meio, C.raiz], chave = C.chaveFolha): string {
  const cab = b64u({ alg: "ES256", x5c }), corpo = b64u(carga);
  const s = createSign("SHA256"); s.update(`${cab}.${corpo}`);
  return `${cab}.${corpo}.${s.sign({ key: chave, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

test("o JWS da Apple: cadeia até a raiz (pela impressão), OIDs e assinatura; qualquer desvio é recusado", () => {
  const agora = new Date();
  const bom = jws({ transactionId: "2000000000000001", signedDate: Date.now() });
  const r = conferirJwsDaApple(bom, { raizSha256: C.raizSha256, agora });
  assert.ok(r.ok && r.carga.transactionId === "2000000000000001");
  assert.equal(conferirJwsDaApple(bom).ok, false, "sem a raiz de teste, vale a da Apple: recusa");
  assert.equal(RAIZ_APPLE_G3_SHA256.length, 64);
  const [h, p] = bom.split(".");
  const mexido = `${h}.${b64u({ transactionId: "2000000000000999", signedDate: Date.now() })}.${bom.split(".")[2]}`;
  assert.equal(conferirJwsDaApple(mexido, { raizSha256: C.raizSha256 }).ok, false, "carga mexida");
  const outraChave = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  assert.equal(conferirJwsDaApple(jws({ a: 1 }, undefined, outraChave), { raizSha256: C.raizSha256 }).ok, false, "assinado por outra chave");
  assert.equal(conferirJwsDaApple(jws({ a: 1 }, [C.folha, C.raiz, C.meio]), { raizSha256: C.raizSha256 }).ok, false, "cadeia fora de ordem");
  assert.equal(conferirJwsDaApple(jws({ a: 1 }, [C.meio, C.meio, C.raiz]), { raizSha256: C.raizSha256 }).ok, false, "a folha sem o OID da App Store");
  assert.equal(conferirJwsDaApple(jws({ a: 1, signedDate: Date.parse("2001-01-01") }), { raizSha256: C.raizSha256 }).ok, false, "fora da validade");
  assert.equal(conferirJwsDaApple("a.b", {}).ok, false);
  assert.equal(conferirJwsDaApple(`${h}.${p}`, {}).ok, false);
});

test("a configuração: bundle, Issuer ID, Key ID e o .p8 (EC P-256)", () => {
  assert.equal(lerBundle("br.com.joeapp.app"), "br.com.joeapp.app");
  assert.equal(lerBundle("semponto"), null);
  assert.equal(lerIssuer("57246542-96FE-1A63-E053-0824D011072A"), "57246542-96fe-1a63-e053-0824d011072a");
  assert.equal(lerIssuer("123"), null);
  assert.equal(lerKeyId("2x9r4hr9pp"), "2X9R4HR9PP");
  assert.equal(lerKeyId("curta"), null);
  const p8 = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  assert.ok(lerChaveP8(p8).ok);
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  assert.equal(lerChaveP8(rsa).ok, false);
  assert.equal(lerChaveP8("lixo").ok, false);
});

test("o token da App Store Server API: ES256 com kid, iss, aud e bid, conferível com a chave pública", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const t = jwtDaApple({ issuerId: "57246542-96fe-1a63-e053-0824d011072a", keyId: "2X9R4HR9PP", bundleId: "br.com.joeapp.app", chave: privateKey.export({ type: "pkcs8", format: "pem" }) as string }, new Date("2026-10-24T12:00:00Z"));
  const [h, p, s] = t.split(".");
  const cab = JSON.parse(Buffer.from(h!, "base64url").toString()), carga = JSON.parse(Buffer.from(p!, "base64url").toString());
  assert.deepEqual(cab, { alg: "ES256", kid: "2X9R4HR9PP", typ: "JWT" });
  assert.equal(carga.aud, "appstoreconnect-v1"); assert.equal(carga.bid, "br.com.joeapp.app"); assert.ok(carga.exp - carga.iat <= 3600);
  assert.ok(verify("sha256", Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(s!, "base64url")));
});

test("a empresa na compra: um UUID fixo por empresa e segredo, no formato da Apple", () => {
  const a = tokenDaEmpresa(8, "segredo"), b = tokenDaEmpresa(8, "segredo"), c = tokenDaEmpresa(9, "segredo"), d = tokenDaEmpresa(8, "outro");
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(a, b); assert.notEqual(a, c); assert.notEqual(a, d);
  assert.ok(mesmoToken(a.toUpperCase(), a)); assert.equal(mesmoToken(c, a), false); assert.equal(mesmoToken(null, a), false);
  assert.equal(transacaoValida("2000000123456789"), "2000000123456789"); assert.equal(transacaoValida("abc"), null);
});

test("o estado: ativa, carência, cancelada que vale até o fim, encerrada, pagamento falhando, estornada; o preço em milésimos", () => {
  const agora = new Date("2026-10-24T12:00:00Z"), depois = Date.parse("2026-11-24T12:00:00Z"), antes = Date.parse("2026-10-01T12:00:00Z");
  const tx = (extra = {}) => ({ productId: "joe_pro_mensal", originalTransactionId: "1000", transactionId: "1001", expiresDate: depois, price: 599900, currency: "BRL", environment: "Sandbox", appAccountToken: "u", ...extra });
  const e1 = estadoDaAssinaturaApple(1, tx(), { autoRenewStatus: 1 }, agora);
  assert.deepEqual([e1.status, e1.produto?.plano, e1.valor, e1.teste, e1.renovaSozinha, e1.proximoVencimento], ["ativa", "pro", 599.9, true, true, "2026-11-24"]);
  assert.equal(estadoDaAssinaturaApple(4, tx(), { autoRenewStatus: 1 }, agora).status, "ativa");
  const canc = estadoDaAssinaturaApple(1, tx(), { autoRenewStatus: 0 }, agora);
  assert.deepEqual([canc.status, canc.planoAte?.getTime()], ["cancelada", depois]);
  assert.deepEqual([estadoDaAssinaturaApple(2, tx({ expiresDate: antes }), null, agora).status, estadoDaAssinaturaApple(2, tx({ expiresDate: antes }), null, agora).planoAte], ["cancelada", null]);
  assert.equal(estadoDaAssinaturaApple(3, tx(), { autoRenewStatus: 1 }, agora).status, "cancelada");
  assert.equal(estadoDaAssinaturaApple(1, tx({ revocationDate: antes }), { autoRenewStatus: 1 }, agora).status, "cancelada");
  assert.equal(estadoDaAssinaturaApple(5, tx(), null, agora).texto, "estornada pela Apple");
});

test("o status da Apple e o aviso V2: o item pelo original; o tipo e o id do aviso", () => {
  const st = { data: [{ subscriptionGroupIdentifier: "21", lastTransactions: [{ originalTransactionId: "1000", status: 1, signedTransactionInfo: "a.b.c", signedRenewalInfo: "d.e.f" }, { originalTransactionId: "2000", status: 2, signedTransactionInfo: "g.h.i" }] }] };
  assert.deepEqual(itemDoStatus(st, "2000"), { status: 2, original: "2000", transacaoJws: "g.h.i", renovacaoJws: null });
  assert.equal(itemDoStatus(st, null)?.original, "1000");
  assert.equal(itemDoStatus({}, "1"), null);
  const av = lerAvisoDaApple({ notificationType: "DID_RENEW", subtype: null, notificationUUID: "abc-123", data: { bundleId: "br.com.joeapp.app", environment: "Sandbox", signedTransactionInfo: "x.y.z" } });
  assert.deepEqual(av, { tipo: "DID_RENEW", subtipo: null, id: "abc-123", bundleId: "br.com.joeapp.app", ambiente: "Sandbox", transacaoJws: "x.y.z" });
  assert.equal(lerAvisoDaApple({ notificationType: "TEST" }), null, "sem o id do aviso");
});
