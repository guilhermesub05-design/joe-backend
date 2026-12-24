import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assinarPedido, codigoValido, desafioDoVerificador, lerCookie, lerPedido, novoNumeroUnico, urlDaAutorizacao, verificadorDoPedido,
  VALIDADE_DO_PEDIDO_MS,
} from "./ia-conta-regras.ts";

const SEGREDO = "segredo-de-teste-com-tamanho-bom";

test("o desafio S256 é o do RFC 7636 (o exemplo da norma)", () => {
  assert.equal(desafioDoVerificador("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
});

test("o verificador sai do número único e do segredo: 43 caracteres válidos, o mesmo nas duas pontas, outro para outro número", () => {
  const n = novoNumeroUnico();
  const v = verificadorDoPedido(SEGREDO, n);
  assert.match(v, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(verificadorDoPedido(SEGREDO, n), v);
  assert.notEqual(verificadorDoPedido(SEGREDO, novoNumeroUnico()), v);
  assert.notEqual(verificadorDoPedido("outro-segredo", n), v);
});

test("o pedido assinado: vale até vencer; adulterado, com outro segredo ou vencido, não vale", () => {
  const agora = 1_800_000_000_000;
  const n = novoNumeroUnico();
  const p = assinarPedido(SEGREDO, 7, 2, n, agora);
  assert.deepEqual(lerPedido(SEGREDO, p, agora + 1000), { u: 7, o: 2, e: agora + VALIDADE_DO_PEDIDO_MS, n });
  assert.equal(lerPedido(SEGREDO, p, agora + VALIDADE_DO_PEDIDO_MS + 1), null, "vencido");
  assert.equal(lerPedido("outro", p, agora), null);
  const [corpo, assinatura] = p.split(".");
  const outro = Buffer.from(JSON.stringify({ u: 7, o: 99, e: agora + 600_000, n })).toString("base64url");
  assert.equal(lerPedido(SEGREDO, `${outro}.${assinatura}`, agora), null, "trocar a empresa quebra a assinatura");
  assert.equal(lerPedido(SEGREDO, `${corpo}.`, agora), null);
  assert.equal(lerPedido(SEGREDO, null, agora), null);
  assert.equal(lerPedido("", p, agora), null, "sem segredo no servidor, nada vale");
});

test("o endereço da autorização leva a volta e o desafio S256", () => {
  const u = new URL(urlDaAutorizacao("https://openrouter.ai/auth", "https://joeapp.com.br/api/ia/openrouter/volta", "abc_DEF-123"));
  assert.equal(u.origin + u.pathname, "https://openrouter.ai/auth");
  assert.equal(u.searchParams.get("callback_url"), "https://joeapp.com.br/api/ia/openrouter/volta");
  assert.equal(u.searchParams.get("code_challenge"), "abc_DEF-123");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
});

test("o cookie do cabeçalho e o código da volta", () => {
  assert.equal(lerCookie("a=1; joe_ia_conexao=x.y%3D; b=2", "joe_ia_conexao"), "x.y=");
  assert.equal(lerCookie("a=1", "joe_ia_conexao"), null);
  assert.equal(lerCookie(undefined, "x"), null);
  assert.ok(codigoValido("abc123DEF456"));
  assert.ok(!codigoValido("curto"));
  assert.ok(!codigoValido("tem espaço no meio"));
  assert.ok(!codigoValido(["lista"]));
});
