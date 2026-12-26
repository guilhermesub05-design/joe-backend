// Issue #8: o Construtor de Fluxos (public/funil-builder.html) tem de abrir
// com a mesma sessão da página do JOE (token e portal), sem pedir login de
// novo e sem usar o token ou o portal de outra conta. Testa a função
// sessaoDoJoe tirada da própria página.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../../public/funil-builder.html", import.meta.url), "utf8");
const fonte = html.match(/function sessaoDoJoe\(w\) \{[\s\S]*?\n\}\n/)?.[0];
assert.ok(fonte, "sessaoDoJoe não encontrada em funil-builder.html");
type Sessao = { token: string | null; portal: string | null };
const sessaoDoJoe = new Function(`${fonte}; return sessaoDoJoe;`)() as (w: unknown) => Sessao;

const guarda = (itens: Record<string, string>) => ({ getItem: (k: string) => itens[k] ?? null });
function janela(o: { local?: Record<string, string>; sessao?: Record<string, string>; pai?: unknown; opener?: unknown } = {}) {
  const w: Record<string, unknown> = { localStorage: guarda(o.local ?? {}), sessionStorage: guarda(o.sessao ?? {}), opener: o.opener ?? null };
  w.parent = o.pai ?? w;
  return w;
}
const app = (token: string | null, portal: string | null = null) => ({ joeTokenAtual: () => token, joePortalAtual: () => portal });

test("login sem 'manter conectado' (token só no sessionStorage) abre o construtor sem pedir login", () => {
  assert.equal(sessaoDoJoe(janela({ sessao: { b2b_token: "real" } })).token, "real");
});

test("no iframe da aba Funil, vale a sessão do app, não um token antigo de outra conta no localStorage", () => {
  assert.equal(sessaoDoJoe(janela({ local: { b2b_token: "demo" }, pai: app("real") })).token, "real");
});

test("aberto em outra aba pelo app, vale a sessão da aba que abriu", () => {
  assert.equal(sessaoDoJoe(janela({ local: { b2b_token: "demo" }, opener: app("real") })).token, "real");
});

test("página de outra origem (acesso bloqueado) não quebra: cai no armazenamento", () => {
  const bloqueada = { get joeTokenAtual() { throw new Error("SecurityError"); } };
  assert.deepEqual(sessaoDoJoe(janela({ local: { b2b_token: "x", b2b_portal: "7" }, pai: bloqueada })), { token: "x", portal: "7" });
});

test("sem sessão nenhuma, continua mostrando o aviso de login", () => {
  assert.equal(sessaoDoJoe(janela({ pai: app(null) })).token, null);
});

test("token do app com portal antigo no localStorage: vale o portal do app, inclusive 'nenhum' (o próprio portal)", () => {
  const local = { b2b_token: "demo", b2b_portal: "99" };
  assert.deepEqual(sessaoDoJoe(janela({ local, pai: app("real", "12") })), { token: "real", portal: "12" });
  assert.deepEqual(sessaoDoJoe(janela({ local, pai: app("real", null) })), { token: "real", portal: null });
});
