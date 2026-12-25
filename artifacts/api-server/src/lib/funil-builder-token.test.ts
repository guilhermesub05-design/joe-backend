// Issue #8: o Construtor de Fluxos (public/funil-builder.html) tem de abrir
// com a mesma sessão da página do JOE, sem pedir login de novo e sem usar o
// token de outra conta. Testa a função tokenDoJoe tirada da própria página.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../../public/funil-builder.html", import.meta.url), "utf8");
const fonte = html.match(/function tokenDoJoe\(w\) \{[\s\S]*?\n\}\n/)?.[0];
assert.ok(fonte, "tokenDoJoe não encontrada em funil-builder.html");
const tokenDoJoe = new Function(`${fonte}; return tokenDoJoe;`)() as (w: unknown) => string | null;

const guarda = (itens: Record<string, string>) => ({ getItem: (k: string) => itens[k] ?? null });
function janela(o: { local?: Record<string, string>; sessao?: Record<string, string>; pai?: unknown; opener?: unknown } = {}) {
  const w: Record<string, unknown> = { localStorage: guarda(o.local ?? {}), sessionStorage: guarda(o.sessao ?? {}), opener: o.opener ?? null };
  w.parent = o.pai ?? w;
  return w;
}
const app = (token: string | null) => ({ joeTokenAtual: () => token });

test("login sem 'manter conectado' (token só no sessionStorage) abre o construtor sem pedir login", () => {
  assert.equal(tokenDoJoe(janela({ sessao: { b2b_token: "real" } })), "real");
});

test("no iframe da aba Funil, vale a sessão do app, não um token antigo de outra conta no localStorage", () => {
  assert.equal(tokenDoJoe(janela({ local: { b2b_token: "demo" }, pai: app("real") })), "real");
});

test("aberto em outra aba pelo app, vale a sessão da aba que abriu", () => {
  assert.equal(tokenDoJoe(janela({ local: { b2b_token: "demo" }, opener: app("real") })), "real");
});

test("página de outra origem (acesso bloqueado) não quebra: cai no armazenamento", () => {
  const bloqueada = { get joeTokenAtual() { throw new Error("SecurityError"); } };
  assert.equal(tokenDoJoe(janela({ local: { b2b_token: "x" }, pai: bloqueada })), "x");
});

test("sem sessão nenhuma, continua mostrando o aviso de login", () => {
  assert.equal(tokenDoJoe(janela({ pai: app(null) })), null);
});
