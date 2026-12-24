import { test } from "node:test";
import assert from "node:assert/strict";
import {
  lerPedidoDeRedefinicao, ehAPropriaConta, textoDaAuditoria, enderecoDoApp,
  SENHA_MINIMA, SENHA_MAXIMA, TAMANHO_SENHA_GERADA,
} from "./redefinir-senha.ts";

test("sem nada no corpo: gera uma senha provisória e pede a troca no próximo acesso", () => {
  for (const corpo of [undefined, null, {}, { modo: "" }, "lixo", 42]) {
    assert.deepEqual(lerPedidoDeRedefinicao(corpo), { ok: true, pedido: { modo: "gerar", exigirTroca: true } }, String(corpo));
  }
});

test("a troca obrigatória só sai quando pedem explicitamente false", () => {
  assert.equal((lerPedidoDeRedefinicao({ exigirTroca: false }) as any).pedido.exigirTroca, false);
  for (const v of [true, "false", 0, null, undefined]) {
    assert.equal((lerPedidoDeRedefinicao({ exigirTroca: v }) as any).pedido.exigirTroca, true, String(v));
  }
});

test("modo desconhecido é recusado, não vira gerar em silêncio", () => {
  const r = lerPedidoDeRedefinicao({ modo: "apagar" });
  assert.equal(r.ok, false);
});

test("definir: a senha é obrigatória, tem mínimo (sem contar espaço) e máximo", () => {
  assert.equal(lerPedidoDeRedefinicao({ modo: "definir" }).ok, false);
  assert.equal(lerPedidoDeRedefinicao({ modo: "definir", senha: 123456 }).ok, false);
  assert.equal(lerPedidoDeRedefinicao({ modo: "definir", senha: "a".repeat(SENHA_MINIMA - 1) }).ok, false);
  assert.equal(lerPedidoDeRedefinicao({ modo: "definir", senha: " ".repeat(SENHA_MINIMA + 3) }).ok, false, "só espaço não é senha");
  assert.equal(lerPedidoDeRedefinicao({ modo: "definir", senha: "a".repeat(SENHA_MAXIMA + 1) }).ok, false);
  const ok = lerPedidoDeRedefinicao({ modo: "definir", senha: " minha senha ", exigirTroca: false });
  assert.deepEqual(ok, { ok: true, pedido: { modo: "definir", senha: " minha senha ", exigirTroca: false } }, "a senha vai como foi digitada");
  assert.equal(lerPedidoDeRedefinicao({ modo: "definir", senha: "a".repeat(SENHA_MINIMA) }).ok, true);
  assert.equal(lerPedidoDeRedefinicao({ modo: "definir", senha: "a".repeat(SENHA_MAXIMA) }).ok, true);
});

test("gerar ignora uma senha que venha junto", () => {
  assert.deepEqual(lerPedidoDeRedefinicao({ modo: "gerar", senha: "x" }), { ok: true, pedido: { modo: "gerar", exigirTroca: true } });
});

test("a própria conta não se redefine por aqui", () => {
  assert.equal(ehAPropriaConta(3, 3), true);
  assert.equal(ehAPropriaConta(3, 4), false);
});

test("a auditoria diz o que houve (a função nem recebe a senha)", () => {
  const t = textoDaAuditoria({ alvoEmail: "carlos@acme.teste", modo: "gerar", exigirTroca: true, sessoesEncerradas: 2 });
  assert.equal(t, "Senha redefinida: carlos@acme.teste (senha provisória gerada pelo sistema; vai criar a própria no próximo acesso; 2 sessões encerradas)");
  assert.match(textoDaAuditoria({ alvoEmail: "a@b", modo: "definir", exigirTroca: false, sessoesEncerradas: 1 }), /digitada.*sem troca obrigatória; 1 sessão encerrada/);
});

test("o endereço da mensagem: só http(s) de verdade, senão o do servidor", () => {
  const srv = "https://joeapp.com.br";
  assert.equal(enderecoDoApp("https://app.cliente.com.br", srv), "https://app.cliente.com.br");
  assert.equal(enderecoDoApp("http://localhost:3000", srv), "http://localhost:3000");
  for (const ruim of ["javascript:alert(1)", "https://a b", "ftp://x", "", null, 3, `https://x.com/${"a".repeat(300)}`, 'https://x.com/"><b>']) {
    assert.equal(enderecoDoApp(ruim, srv), srv, String(ruim));
  }
});

test("a senha gerada tem tamanho de sobra", () => {
  assert.ok(TAMANHO_SENHA_GERADA >= 12);
});
