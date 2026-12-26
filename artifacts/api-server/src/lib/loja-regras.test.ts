import { test } from "node:test";
import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import {
  PRODUTOS_GOOGLE, assetLinks, chaveConfere, estadoDaAssinaturaGoogle, jwtDaContaDeServico, lerAvisoDoGoogle, lerContaDeServico,
  lerDigitais, lerProdutosDaLoja, lerTaxa, novaChaveDoAviso, precoNaLoja, produtoGoogle, tabelaDaLoja, taxaSobre, tokenValido,
} from "./loja-regras.ts";

test("o preço na loja: o do site mais a taxa, para cima no próximo ,90; o que sobra cobre o preço do site", () => {
  assert.equal(precoNaLoja(199, 15), 234.9);
  assert.equal(precoNaLoja(1990, 15), 2341.9);
  assert.equal(precoNaLoja(499, 15), 587.9);
  assert.equal(precoNaLoja(4990, 15), 5870.9);
  assert.equal(precoNaLoja(199, 0), 199.9);
  assert.equal(precoNaLoja(100, 15), 117.9, "117,65 → 117,90");
  for (const l of tabelaDaLoja(15)) assert.ok(l.liquido >= l.preco_site, `${l.produto}: ${l.liquido} ≥ ${l.preco_site}`);
  const t = tabelaDaLoja(15).find((l) => l.produto === "joe_pro_anual")!;
  assert.deepEqual([t.preco_site, t.preco_loja, t.taxa], [2970, 3494.9, 524.24]); // reformulação PME (#17): Essential anual
  assert.equal(taxaSobre(234.9, 15), 35.24);
  assert.equal(lerTaxa("15,5"), 15.5);
  assert.equal(lerTaxa(60), null);
  assert.equal(lerTaxa("x"), null);
});

test("os produtos: plano e ciclo de cada um; o token da compra", () => {
  assert.equal(PRODUTOS_GOOGLE.length, 8);
  assert.deepEqual(PRODUTOS_GOOGLE.map((p) => p.id), ["joe_standard_mensal", "joe_standard_anual", "joe_pro_mensal", "joe_pro_anual",
    "joe_business_mensal", "joe_business_anual", "joe_ultra_mensal", "joe_ultra_anual"], "o ID é joe_<plano>_<ciclo>: o app monta assim");
  assert.deepEqual(produtoGoogle("joe_ultra_anual"), { id: "joe_ultra_anual", plano: "ultra", ciclo: "anual" });
  const tab = tabelaDaLoja(15);
  assert.deepEqual(tab.filter((l) => l.plano === "business" || l.plano === "ultra").map((l) => [l.produto, l.preco_site, l.preco_loja]),
    [["joe_business_mensal", 497, 584.9], ["joe_business_anual", 4970, 5847.9], ["joe_ultra_mensal", 897, 1055.9], ["joe_ultra_anual", 8970, 10553.9]]);
  assert.deepEqual(produtoGoogle("joe_standard_anual"), { id: "joe_standard_anual", plano: "standard", ciclo: "anual" });
  assert.equal(produtoGoogle("outro"), null);
  assert.equal(tokenValido("abc"), null);
  assert.equal(tokenValido("a".repeat(30) + ".AO-J1Oz_x"), "a".repeat(30) + ".AO-J1Oz_x");
  assert.equal(tokenValido("a".repeat(30) + " espaço"), null);
});

test("a conta de serviço: o JSON do Google, a chave que abre; o JWT assinado confere com a chave pública", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const json = JSON.stringify({ type: "service_account", project_id: "joe-play", client_email: "joe-play@joe-play.iam.gserviceaccount.com", private_key: pem });
  const r = lerContaDeServico(json);
  assert.ok(r.ok && r.conta.email === "joe-play@joe-play.iam.gserviceaccount.com" && r.conta.projeto === "joe-play");
  assert.equal(lerContaDeServico("{nao é json").ok, false);
  assert.equal(lerContaDeServico(JSON.stringify({ type: "authorized_user" })).ok, false);
  const ruim = lerContaDeServico(JSON.stringify({ type: "service_account", client_email: "x@y.iam.gserviceaccount.com", private_key: "-----BEGIN PRIVATE KEY-----\nlixo\n-----END PRIVATE KEY-----" }));
  assert.ok(!ruim.ok && !ruim.erro.includes("lixo"), "o erro não repete a chave");
  if (!r.ok) return;
  const jwt = jwtDaContaDeServico(r.conta, new Date("2026-10-24T12:00:00Z"));
  const [cab, corpo, ass] = jwt.split(".");
  const v = createVerify("RSA-SHA256"); v.update(`${cab}.${corpo}`);
  assert.ok(v.verify(publicKey, Buffer.from(ass!, "base64url")));
  const c = JSON.parse(Buffer.from(corpo!, "base64url").toString());
  assert.deepEqual([c.iss, c.scope, c.aud, c.exp - c.iat], ["joe-play@joe-play.iam.gserviceaccount.com", "https://www.googleapis.com/auth/androidpublisher", "https://oauth2.googleapis.com/token", 3600]);
});

test("o estado no Google vira o do JOE: ativa (e na carência), cancelada que ainda vale, em espera sem o plano, pendente", () => {
  const agora = new Date("2026-10-24T12:00:00Z");
  const base = (estado: string, expira: string) => ({
    subscriptionState: estado, acknowledgementState: "ACKNOWLEDGEMENT_STATE_PENDING", linkedPurchaseToken: "antigo", latestOrderId: "GPA.1",
    lineItems: [{ productId: "joe_pro_mensal", expiryTime: expira, autoRenewingPlan: { autoRenewEnabled: true, recurringPrice: { currencyCode: "BRL", units: "587", nanos: 900000000 } } }],
  });
  const a = estadoDaAssinaturaGoogle(base("SUBSCRIPTION_STATE_ACTIVE", "2026-11-24T12:00:00Z"), agora);
  assert.deepEqual([a.status, a.produto?.plano, a.proximoVencimento, a.valor, a.reconhecida, a.tokenAnterior, a.renovaSozinha], ["ativa", "pro", "2026-11-24", 587.9, false, "antigo", true]);
  assert.equal(estadoDaAssinaturaGoogle(base("SUBSCRIPTION_STATE_IN_GRACE_PERIOD", "2026-10-25T00:00:00Z"), agora).status, "ativa");
  const c = estadoDaAssinaturaGoogle(base("SUBSCRIPTION_STATE_CANCELED", "2026-11-01T00:00:00Z"), agora);
  assert.deepEqual([c.status, c.planoAte?.toISOString()], ["cancelada", "2026-11-01T00:00:00.000Z"]);
  assert.equal(estadoDaAssinaturaGoogle(base("SUBSCRIPTION_STATE_CANCELED", "2026-10-01T00:00:00Z"), agora).planoAte, null);
  const h = estadoDaAssinaturaGoogle(base("SUBSCRIPTION_STATE_ON_HOLD", "2026-10-20T00:00:00Z"), agora);
  assert.deepEqual([h.status, h.planoAte], ["cancelada", null]);
  assert.equal(estadoDaAssinaturaGoogle(base("SUBSCRIPTION_STATE_PENDING", "2026-11-24T00:00:00Z"), agora).status, "pendente");
  assert.equal(estadoDaAssinaturaGoogle({ ...base("SUBSCRIPTION_STATE_ACTIVE", "2026-11-24T00:00:00Z"), testPurchase: {} }, agora).teste, true);
});

test("o aviso do Pub/Sub: teste, assinatura (com o tipo em português) e estorno; lixo é ignorado", () => {
  const push = (d: unknown) => ({ message: { data: Buffer.from(JSON.stringify(d)).toString("base64"), messageId: "m-1" }, subscription: "projects/x/subscriptions/y" });
  assert.deepEqual(lerAvisoDoGoogle(push({ packageName: "br.com.joeapp.twa", testNotification: { version: "1.0" } })), { tipo: "teste", pacote: "br.com.joeapp.twa", id: "m-1" });
  const a = lerAvisoDoGoogle(push({ packageName: "br.com.joeapp.twa", subscriptionNotification: { notificationType: 2, purchaseToken: "tok", subscriptionId: "joe_pro_mensal" } }));
  assert.deepEqual(a, { tipo: "assinatura", pacote: "br.com.joeapp.twa", id: "m-1", evento: "RENOVADA", token: "tok", produto: "joe_pro_mensal" });
  assert.equal(lerAvisoDoGoogle(push({ voidedPurchaseNotification: { purchaseToken: "tok2", orderId: "GPA.2", productType: 1 } }))?.tipo, "estorno");
  assert.equal(lerAvisoDoGoogle({ message: { data: "!!!", messageId: "x" } }), null);
  assert.equal(lerAvisoDoGoogle(null), null);
});

test("a chave do aviso, as impressões digitais do app e o assetlinks", () => {
  const k = novaChaveDoAviso();
  assert.match(k, /^[A-Za-z0-9_-]{24}$/);
  assert.equal(chaveConfere(k, k), true);
  assert.equal(chaveConfere("outra", k), false);
  assert.equal(chaveConfere(k, null), false);
  const d = "14:6D:E9:83:C5:73:06:50:D8:EE:B9:95:2F:34:FC:64:16:A0:83:42:E6:1D:BE:A8:8A:04:96:B2:3F:CF:44:E5";
  assert.deepEqual(lerDigitais(`${d.toLowerCase()}, ${d}`), [d], "repetida sai; minúscula vira maiúscula");
  assert.equal(lerDigitais("12:34"), null);
  assert.deepEqual(assetLinks("br.com.joeapp.twa", [d])[0]!.target, { namespace: "android_app", package_name: "br.com.joeapp.twa", sha256_cert_fingerprints: [d] });
});

test("os produtos no Play Console: quais existem, ativos, e o preço no Brasil", () => {
  const r = lerProdutosDaLoja({ subscriptions: [
    { productId: "joe_pro_mensal", basePlans: [{ basePlanId: "mensal", state: "ACTIVE", autoRenewingBasePlanType: { billingPeriodDuration: "P1M" }, regionalConfigs: [{ regionCode: "BR", price: { currencyCode: "BRL", units: "587", nanos: 900000000 } }] }] },
    { productId: "joe_standard_mensal", basePlans: [{ basePlanId: "mensal", state: "DRAFT" }] },
  ] });
  assert.deepEqual(r.find((x) => x.produto === "joe_pro_mensal"), { produto: "joe_pro_mensal", existe: true, ativo: true, preco_br: 587.9, periodo: "P1M" });
  assert.deepEqual(r.find((x) => x.produto === "joe_standard_mensal"), { produto: "joe_standard_mensal", existe: true, ativo: false, preco_br: null, periodo: null });
  assert.equal(r.find((x) => x.produto === "joe_pro_anual")?.existe, false);
});
