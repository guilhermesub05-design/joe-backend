import { test } from "node:test";
import assert from "node:assert/strict";
import {
  base32, deBase32, codigoDoPasso, conferirCodigo, passoDe, uriDoAutenticador, novoSegredo, segredoLegivel,
  novosCodigosDeRecuperacao, hashDaRecuperacao, usarRecuperacao, exigeDoisFatores, recomendaDoisFatores,
  novoDesafio, desafioComFormatoValido,
} from "./dois-fatores.ts";

// O segredo dos vetores de teste da RFC 6238 (SHA-1): "12345678901234567890".
const RFC = Buffer.from("12345678901234567890", "ascii");

test("base32 ida e volta (o formato do segredo no QR)", () => {
  assert.equal(base32(RFC), "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  assert.deepEqual(deBase32("gezd gnbv gy3t qojq gezd gnbv gy3t qojq"), RFC);
  const s = novoSegredo();
  assert.match(s, /^[A-Z2-7]{32}$/);
  assert.equal(base32(deBase32(s)), s);
  assert.equal(segredoLegivel("ABCDEFGH"), "ABCD EFGH");
  assert.throws(() => deBase32("1!"));
});

test("os vetores da RFC 6238 (8 dígitos) e os 6 dígitos do app", () => {
  const casos: [number, string][] = [[59, "94287082"], [1111111109, "07081804"], [1111111111, "14050471"], [1234567890, "89005924"], [2000000000, "69279037"]];
  for (const [t, esperado] of casos) {
    assert.equal(codigoDoPasso(RFC, Math.floor(t / 30), 8), esperado, `T=${t}`);
    assert.equal(codigoDoPasso(base32(RFC), Math.floor(t / 30)), esperado.slice(2), `T=${t} (6 dígitos)`);
  }
});

test("conferir: aceita o passo atual e o vizinho; recusa o resto e o código reusado", () => {
  const s = base32(RFC);
  const agora = 1234567890 * 1000;
  const p = passoDe(agora);
  assert.equal(conferirCodigo(s, codigoDoPasso(s, p), agora, null), p);
  assert.equal(conferirCodigo(s, codigoDoPasso(s, p - 1), agora, null), p - 1, "relógio do celular 30 s atrasado");
  assert.equal(conferirCodigo(s, codigoDoPasso(s, p + 1), agora, null), p + 1, "30 s adiantado");
  assert.equal(conferirCodigo(s, codigoDoPasso(s, p - 2), agora, null), null, "um minuto fora: não");
  assert.equal(conferirCodigo(s, codigoDoPasso(s, p), agora, p), null, "o mesmo código não vale duas vezes");
  assert.equal(conferirCodigo(s, ` ${codigoDoPasso(s, p).slice(0, 3)} ${codigoDoPasso(s, p).slice(3)} `, agora, null), p, "com espaço no meio");
  assert.equal(conferirCodigo(s, "12345", agora, null), null);
  assert.equal(conferirCodigo(s, "abcdef", agora, null), null);
  assert.equal(conferirCodigo(s, undefined, agora, null), null);
});

test("o endereço do QR", () => {
  assert.equal(uriDoAutenticador("ABC", "ana@x.com"), "otpauth://totp/JOE%3Aana%40x.com?secret=ABC&issuer=JOE&algorithm=SHA1&digits=6&period=30");
});

test("códigos de recuperação: 8, legíveis, de uso único", () => {
  const cods = novosCodigosDeRecuperacao();
  assert.equal(cods.length, 8);
  assert.equal(new Set(cods).size, 8);
  for (const c of cods) assert.match(c, /^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
  const hashes = cods.map(hashDaRecuperacao);
  const sobra = usarRecuperacao(hashes, cods[3]!.toLowerCase().replace("-", " "));
  assert.equal(sobra?.length, 7, "aceita minúscula e sem hífen");
  assert.equal(usarRecuperacao(sobra!, cods[3]), null, "não vale de novo");
  assert.equal(usarRecuperacao(hashes, "AAAA-AAAA"), null);
  assert.equal(usarRecuperacao(hashes, "123"), null);
});

test("quem precisa: ninguém é obrigado (nem o Master Admin, desde a melhorias-93); recomendada à gestão", () => {
  assert.equal(exigeDoisFatores("admin", false), false);
  assert.equal(exigeDoisFatores("admin", true), false);
  assert.equal(exigeDoisFatores("diretor", false), false);
  assert.equal(recomendaDoisFatores("diretor"), true);
  assert.equal(recomendaDoisFatores("vendedor"), false);
});

test("desafio do login: 43 caracteres base64url", () => {
  const d = novoDesafio();
  assert.ok(desafioComFormatoValido(d));
  assert.equal(desafioComFormatoValido("curto"), false);
  assert.equal(desafioComFormatoValido(null), false);
});
