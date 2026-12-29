import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {
  identidadeDoBanco, candidatosDeLocal, pastaDaEmpresa, pastaParaListar, donosNaPasta, legadasParaMigrar, decisaoAoCair, QUEDAS_ATE_PARAR, avisoQrRecusado,
  dentro, ESPERA_SUBSTITUIDA_MS, ESPERAS_AO_CAIR_MS, credsPareadas, qrNovoAposDeslogar, PEDIDO_NA_TELA_MS,
} from "./whatsapp-pasta.ts";

test("a impressão digital do banco não depende da senha nem de pooler × conexão direta", () => {
  const a = identidadeDoBanco("postgresql://postgres.abcdefghij:SenhaVelha@aws-0-sa-east-1.pooler.supabase.com:6543/postgres");
  const b = identidadeDoBanco("postgresql://postgres.abcdefghij:SenhaNova!@aws-0-sa-east-1.pooler.supabase.com:5432/postgres");
  const c = identidadeDoBanco("postgresql://postgres:OutraSenha@db.abcdefghij.supabase.co:5432/postgres");
  const outro = identidadeDoBanco("postgresql://postgres.zzzzzzzzzz:x@aws-0-sa-east-1.pooler.supabase.com:6543/postgres");
  assert.equal(a.chave, b.chave, "trocar a senha (rotação) não perde a sessão");
  assert.equal(a.chave, c.chave, "pooler e direto são o mesmo projeto");
  assert.notEqual(a.chave, outro.chave, "outro projeto, outra pasta");
  assert.match(a.chave, /^[0-9a-f]{12}$/);
  assert.ok(!/Senha/.test(JSON.stringify([a, b, c])), "a senha não aparece em lugar nenhum");
  const local = identidadeDoBanco("postgresql://postgres@127.0.0.1:55432/joe_matriz");
  const local2 = identidadeDoBanco("postgresql://postgres@127.0.0.1:55432/joe_outro");
  assert.notEqual(local.chave, local2.chave, "outro banco no mesmo servidor, outra pasta");
  assert.equal(identidadeDoBanco(undefined).chave, "sem-banco");
});

test("os lugares, na ordem: WPP_SESSION_DIR manda; senão a pasta pessoal; senão a de cima do app; por último o antigo", () => {
  const cwd = "/home/u1/domains/joeapp/nodejs";
  assert.deepEqual(candidatosDeLocal({ env: " /srv/wpp ", cwd, home: "/home/u1", banco: "abc" }), [{ tipo: "explicita", base: "/srv/wpp" }]);
  assert.deepEqual(candidatosDeLocal({ cwd, home: "/home/u1", banco: "abc" }), [
    { tipo: "padrao", raiz: "/home/u1/.joe-dados/whatsapp/abc" },
    { tipo: "padrao", raiz: "/home/u1/domains/joeapp/.joe-dados/whatsapp/abc" },
    { tipo: "legado", base: "/home/u1/domains/joeapp/nodejs/.wpp-session" },
  ]);
  // HOME apontando para a própria pasta do app (acontece em PaaS): não serve.
  const r = candidatosDeLocal({ cwd: "/app", home: "/app", banco: "abc" });
  assert.deepEqual(r.map((x) => x.tipo), ["padrao", "legado"]);
  assert.equal(r[0]!.tipo === "padrao" && r[0]!.raiz, "/.joe-dados/whatsapp/abc");
  assert.ok(dentro("/app/x", "/app") && dentro("/app", "/app") && !dentro("/apple", "/app") && !dentro("/", "/app"));
});

test("a pasta de cada empresa e quem é descoberto no arranque", () => {
  const padrao = { tipo: "padrao" as const, raiz: "/h/.joe-dados/whatsapp/abc" };
  assert.equal(pastaDaEmpresa(padrao, 1), path.join(padrao.raiz, "empresa-1"));
  assert.equal(pastaDaEmpresa(padrao, 9), path.join(padrao.raiz, "empresa-9"));
  assert.equal(pastaParaListar(padrao), padrao.raiz);
  assert.deepEqual(donosNaPasta(padrao, ["empresa-9", "LEIA-ME.txt", "empresa-1", "empresa-x", "empresa-2.copiando"]), [1, 9]);
  const exp = { tipo: "explicita" as const, base: "/srv/wpp" };
  assert.equal(pastaDaEmpresa(exp, 1), "/srv/wpp");
  assert.equal(pastaDaEmpresa(exp, 7), "/srv/wpp-7");
  assert.equal(pastaParaListar(exp), "/srv");
  assert.deepEqual(donosNaPasta(exp, ["wpp", "wpp-7", "wpp-abc", "outra"]), [1, 7]);
  assert.deepEqual(legadasParaMigrar([".wpp-session-12", "dist", ".wpp-session", ".wpp-session-x", "node_modules"]), [
    { nome: ".wpp-session", dono: 1 }, { nome: ".wpp-session-12", dono: 12 },
  ]);
});

test("quando a conexão cai: deslogado limpa, substituída espera, o resto reconecta na hora", () => {
  assert.deepEqual(decisaoAoCair(401), { acao: "limpar" });
  assert.deepEqual(decisaoAoCair(440), { acao: "reconectar", esperaMs: ESPERA_SUBSTITUIDA_MS });
  assert.ok(ESPERA_SUBSTITUIDA_MS >= 60_000);
  for (const c of [515, 428, 408, 500, 503, undefined]) assert.deepEqual(decisaoAoCair(c), { acao: "reconectar", esperaMs: 0 }, String(c));
});

test("quedas seguidas esperam cada vez mais; o pedido de reinício do WhatsApp (515) nunca espera", () => {
  const esperas = [0, 1, 2, 3, 4, 5, 6, 8].map((n) => (decisaoAoCair(408, n) as { esperaMs: number }).esperaMs);
  assert.deepEqual(esperas, [0, 2_000, 5_000, 15_000, 30_000, 60_000, 60_000, 60_000]);
  // Issue #6: na 10ª queda seguida sem abrir, para de tentar (a tela avisa com o código).
  assert.deepEqual(decisaoAoCair(405, QUEDAS_ATE_PARAR - 1), { acao: "parar" });
  assert.deepEqual(decisaoAoCair(405, 50), { acao: "parar" });
  assert.match(avisoQrRecusado(405), /código 405/);
  assert.deepEqual(ESPERAS_AO_CAIR_MS, [0, 2_000, 5_000, 15_000, 30_000, 60_000]);
  assert.deepEqual(decisaoAoCair(515, 7), { acao: "reconectar", esperaMs: 0 }, "fim do pareamento pelo QR");
  assert.deepEqual(decisaoAoCair(401, 3), { acao: "limpar" });
  assert.deepEqual(decisaoAoCair(440, 3), { acao: "reconectar", esperaMs: ESPERA_SUBSTITUIDA_MS });
  assert.deepEqual(decisaoAoCair(undefined, -2), { acao: "reconectar", esperaMs: 0 });
  assert.deepEqual(decisaoAoCair(undefined, 1.5), { acao: "reconectar", esperaMs: 0 });
});

test("melhorias-95: pareada é ter `me` — o QR não marca `registered` (e a sessão não era retomada no reinício)", () => {
  assert.equal(credsPareadas({ registered: false, me: { id: "5531900000000:7@s.whatsapp.net", name: "JOE" } }), true); // pelo QR
  assert.equal(credsPareadas({ registered: true, me: { id: "5531900000000:2@s.whatsapp.net" } }), true); // pelo código
  assert.equal(credsPareadas({ registered: false }), false); // QR mostrado e nunca lido
  assert.equal(credsPareadas({ registered: true, me: {} }), false);
  assert.equal(credsPareadas(null), false);
  assert.equal(credsPareadas("lixo"), false);
});

test("melhorias-95: QR novo sozinho só para quem acabou de clicar em Gerar QR", () => {
  const agora = 1_000_000_000;
  assert.equal(qrNovoAposDeslogar(agora - 65_000, agora), true); // clicou há pouco: a tela está aberta
  assert.equal(qrNovoAposDeslogar(agora - PEDIDO_NA_TELA_MS - 1, agora), false); // faz tempo
  assert.equal(qrNovoAposDeslogar(0, agora), false); // retomada do arranque: ninguém clicou
});

test("issue #6: isolamento — cada empresa tem uma pasta de sessão só dela, nenhuma dentro da outra", () => {
  for (const local of [{ tipo: "padrao" as const, raiz: "/h/.joe-dados/whatsapp/abc" }, { tipo: "explicita" as const, base: "/srv/wpp" }]) {
    const pastas = Array.from({ length: 500 }, (_, i) => pastaDaEmpresa(local, i + 1));
    assert.equal(new Set(pastas).size, pastas.length, "uma pasta por empresa");
    for (const a of pastas.slice(0, 60)) for (const b of pastas) {
      if (a === b) continue;
      const rel = path.relative(a, b);
      assert.ok(rel.startsWith("..") || path.isAbsolute(rel), `${b} não pode estar dentro de ${a}`);
    }
    // E quem é descoberto no arranque volta para a empresa certa.
    const nomes = pastas.slice(0, 20).map((p) => path.basename(p));
    assert.deepEqual(donosNaPasta(local, nomes), Array.from({ length: 20 }, (_, i) => i + 1));
  }
});
