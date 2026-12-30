import { test } from "node:test";
import assert from "node:assert/strict";
import { FreioDeLogin, JANELA_MS, recadoDoFreio } from "./freio-login.ts";

test("issue #1: 5 senhas erradas do mesmo e-mail e IP travam; a janela passa e destrava", () => {
  const f = new FreioDeLogin(); const t0 = 1_000_000;
  for (let i = 0; i < 4; i++) { assert.equal(f.pode("a@x.com", "1.1.1.1", t0 + i).ok, true); f.falhou("a@x.com", "1.1.1.1", t0 + i); }
  assert.equal(f.pode("a@x.com", "1.1.1.1", t0 + 10).ok, true, "4 erros ainda deixam tentar");
  f.falhou("A@X.com ", "1.1.1.1", t0 + 10);
  const p = f.pode("a@x.com", "1.1.1.1", t0 + 20);
  assert.equal(p.ok, false); assert.equal((p as { minutos: number }).minutos, 15);
  assert.equal(f.pode("a@x.com", "1.1.1.1", t0 + JANELA_MS + 11).ok, true, "passada a janela, tenta de novo");
});

test("issue #1: o atacante em outro IP não tranca o dono; acertar a senha zera as falhas", () => {
  const f = new FreioDeLogin(); const t0 = 5_000_000;
  for (let i = 0; i < 5; i++) f.falhou("dono@x.com", "6.6.6.6", t0 + i);
  assert.equal(f.pode("dono@x.com", "6.6.6.6", t0 + 9).ok, false);
  assert.equal(f.pode("dono@x.com", "2.2.2.2", t0 + 9).ok, true, "o dono, no IP dele, entra");
  for (let i = 0; i < 4; i++) f.falhou("b@x.com", "3.3.3.3", t0 + i);
  f.acertou("b@x.com", "3.3.3.3");
  for (let i = 0; i < 4; i++) f.falhou("b@x.com", "3.3.3.3", t0 + 100 + i);
  assert.equal(f.pode("b@x.com", "3.3.3.3", t0 + 200).ok, true, "o acerto zerou a conta");
});

test("issue #1: 30 erros de um IP em e-mails diferentes travam o IP (lista de senhas vazadas)", () => {
  const f = new FreioDeLogin(); const t0 = 9_000_000;
  for (let i = 0; i < 30; i++) f.falhou(`u${i}@x.com`, "7.7.7.7", t0 + i);
  assert.equal(f.pode("novo@x.com", "7.7.7.7", t0 + 50).ok, false);
  assert.equal(f.pode("novo@x.com", "8.8.8.8", t0 + 50).ok, true);
  assert.match(recadoDoFreio(1), /1 minuto e/);
});
