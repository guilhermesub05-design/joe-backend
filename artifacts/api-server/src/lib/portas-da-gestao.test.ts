import { test } from "node:test";
import assert from "node:assert/strict";
import { soGestao, oProprioOu, SO_GESTAO } from "./portas-da-gestao.ts";

function chamar(mw: (req: any, res: any, next: () => void) => unknown, req: any) {
  const r = { status: 0, corpo: null as unknown, passou: false };
  const res = { status(n: number) { r.status = n; return this; }, json(c: unknown) { r.corpo = c; return this; } };
  mw(req, res, () => { r.passou = true; });
  return r;
}

test("soGestao: diretor, gestor e Master Admin passam", () => {
  for (const role of ["admin", "diretor", "gestor"]) assert.equal(chamar(soGestao, { user: { role } }).passou, true, role);
});

test("soGestao: vendedor e papel desconhecido levam 403 com a frase de sempre", () => {
  for (const role of ["vendedor", "estagiario", ""]) {
    const r = chamar(soGestao, { user: { role } });
    assert.equal(r.passou, false, role);
    assert.equal(r.status, role ? 403 : 401, role);
  }
  assert.deepEqual(chamar(soGestao, { user: { role: "vendedor" } }).corpo, { error: SO_GESTAO });
});

test("soGestao: sem sessão, 401", () => {
  assert.equal(chamar(soGestao, {}).status, 401);
});

test("oProprioOu: o próprio cadastro passa sem consultar a porta", () => {
  let consultou = false;
  const porta = (_q: any, res: any) => { consultou = true; res.status(403).json({}); };
  const r = chamar(oProprioOu(porta), { params: { id: "100" }, sellerId: 100, user: { role: "vendedor" } });
  assert.equal(r.passou, true);
  assert.equal(consultou, false);
});

test("oProprioOu: o cadastro de outra pessoa (ou sem vínculo) cai na porta", () => {
  const porta = (_q: any, res: any) => { res.status(403).json({ error: "porta" }); };
  for (const req of [
    { params: { id: "101" }, sellerId: 100 },
    { params: { id: "100" }, sellerId: null },
    { params: { id: "0" }, sellerId: 0 },
    { params: { id: "abc" }, sellerId: 100 },
  ]) {
    const r = chamar(oProprioOu(porta), { ...req, user: { role: "vendedor" } });
    assert.equal(r.passou, false, JSON.stringify(req));
    assert.equal(r.status, 403);
  }
});
