import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { configDaMeta, cifrar, decifrar, aadDaEmpresa, novoPkce, assinaturaConfere, lerSignedRequest, permissoesCompletas } from "./meta-regras.ts";

test("meta: desligada sem o app; chave do cofre pelo ambiente ou derivada do segredo", () => {
  assert.equal(configDaMeta({}), null);
  // As credenciais sozinhas não ligam (elas existem por causa do WhatsApp oficial): precisa META_CONEXAO=ligada.
  assert.equal(configDaMeta({ META_APP_ID: "1", META_APP_SECRET: "s" }), null);
  const L = { META_CONEXAO: "ligada" };
  const c = configDaMeta({ ...L, META_APP_ID: "1", META_APP_SECRET: "s" })!;
  assert.equal(c.chaveDoCofre.length, 32);
  assert.deepEqual(configDaMeta({ ...L, META_APP_ID: "1", META_APP_SECRET: "s" })!.chaveDoCofre, c.chaveDoCofre);
  assert.equal(configDaMeta({ ...L, META_APP_ID: "1", META_APP_SECRET: "s", META_COFRE_CHAVE: "ab".repeat(32) })!.chaveDoCofre.toString("hex"), "ab".repeat(32));
});
test("meta: cofre AES-GCM abre só com a mesma chave e a mesma empresa (AAD)", () => {
  const k = randomBytes(32), c = cifrar(k, "EAAtoken", aadDaEmpresa(7));
  assert.ok(!c.includes("EAAtoken"));
  assert.equal(decifrar(k, c, aadDaEmpresa(7)), "EAAtoken");
  assert.equal(decifrar(k, c, aadDaEmpresa(8)), null);
  assert.equal(decifrar(randomBytes(32), c, aadDaEmpresa(7)), null);
  assert.equal(decifrar(k, c.slice(0, -2) + "xx", aadDaEmpresa(7)), null);
});
test("meta: PKCE S256, assinatura do aviso e signed_request", () => {
  const p = novoPkce();
  assert.equal(p.desafio, createHash("sha256").update(p.verificador).digest("base64url"));
  const corpo = Buffer.from('{"object":"page"}');
  const sig = "sha256=" + createHmac("sha256", "seg").update(corpo).digest("hex");
  assert.ok(assinaturaConfere(corpo, sig, "seg"));
  assert.ok(!assinaturaConfere(corpo, sig, "outro"));
  assert.ok(!assinaturaConfere(Buffer.from('{"object":"x"}'), sig, "seg"));
  assert.ok(!assinaturaConfere(corpo, undefined, "seg"));
  const payload = Buffer.from(JSON.stringify({ algorithm: "HMAC-SHA256", user_id: "42" })).toString("base64url");
  const sr = createHmac("sha256", "seg").update(payload).digest("base64url") + "." + payload;
  assert.equal(lerSignedRequest(sr, "seg")?.user_id, "42");
  assert.equal(lerSignedRequest(sr, "outro"), null);
  assert.equal(lerSignedRequest("lixo", "seg"), null);
});
test("meta: permissões com padrão e valor estranho fechado", () => {
  assert.deepEqual(permissoesCompletas({}), { crm: "ler", agenda: "ler", precificacao: "nada", financeiro: "nada", marketing: "nada" });
  assert.equal(permissoesCompletas({ financeiro: "preparar", crm: "tudo" }).crm, "nada");
  assert.equal(permissoesCompletas({ financeiro: "preparar" }).financeiro, "preparar");
});
test("meta: avisos viram eventos (mensagem e comentário, sem eco nem a própria página) e o filtro de interesse", async () => {
  const { eventosDoAviso, ehInteresse } = await import("./meta-regras.ts");
  const ev = eventosDoAviso({ object: "page", entry: [{ id: "555", messaging: [{ sender: { id: "psid-1" }, message: { text: "Oi, quanto custa?" } }, { sender: { id: "555" }, message: { text: "eco" } }, { sender: { id: "x" }, message: { text: "oi", is_echo: true } }],
    changes: [{ field: "feed", value: { item: "comment", verb: "add", from: { id: "u9", name: "João" }, message: "Tem disponível?" } }, { field: "feed", value: { item: "like", verb: "add", from: { id: "u8" } } }] }] });
  assert.deepEqual(ev.map((e) => [e.canal, e.tipo, e.remetenteId, e.nome]), [["facebook", "mensagem", "psid-1", null], ["facebook", "comentario", "u9", "João"]]);
  const ig = eventosDoAviso({ object: "instagram", entry: [{ id: "777", changes: [{ field: "comments", value: { from: { id: "ig1", username: "ana" }, text: "preço?" } }] }] });
  assert.deepEqual(ig.map((e) => [e.canal, e.tipo, e.nome]), [["instagram", "comentario", "ana"]]);
  assert.deepEqual(eventosDoAviso({ object: "user", entry: [] }), []);
  assert.ok(ehInteresse("Qual o valor?")); assert.ok(ehInteresse("tenho interesse")); assert.ok(!ehInteresse("Que foto linda 😍"));
});
