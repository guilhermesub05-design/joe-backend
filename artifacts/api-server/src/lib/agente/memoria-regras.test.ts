import { test } from "node:test";
import assert from "node:assert/strict";
import { textoParaGuardar, textoDaMemoria } from "./memoria-regras.ts";

test("memória: guarda texto limpo e recusa senha, documento, cartão e chave", () => {
  assert.deepEqual(textoParaGuardar("  a Acme   decide com o CFO "), { ok: true, texto: "a Acme decide com o CFO" });
  assert.equal(textoParaGuardar("ok").ok, false);
  for (const t of ["minha senha é 1234", "CPF 123.456.789-00", "cartão 4111 1111 1111 1111", "a chave é sk-abc123", "AQ.Ab8RN6Kxxxxxxxxxxxx"]) assert.equal(textoParaGuardar(t).ok, false, t);
  assert.equal(textoParaGuardar("x".repeat(500)).ok && (textoParaGuardar("x".repeat(500)) as { texto: string }).texto.length, 300);
});
test("memória: o bloco do prompt traz número, escopo e a regra de lembrar/esquecer", () => {
  const t = textoDaMemoria([{ id: 7, texto: "Tom informal com a Acme", empresa: true }, { id: 9, texto: "Prefiro números redondos", empresa: false }]);
  assert.match(t, /#7 \[empresa\] Tom informal com a Acme/); assert.match(t, /#9 \[só desta pessoa\] Prefiro números redondos/);
  assert.match(t, /ferramenta lembrar/); assert.match(t, /esquecer com o número/);
  assert.match(textoDaMemoria([]), /Nada guardado ainda/);
});
