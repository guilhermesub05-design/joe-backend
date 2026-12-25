import { test } from "node:test";
import assert from "node:assert/strict";
import {
  lerGanho, descricaoDoGanho, chaveDoNegocio, mensalidadesPagas, descricaoDaMensalidade, descricaoDaRecargaNaEmpresa, SO_FINANCEIRO_RECEBE,
} from "./negocio-financeiro-regras.ts";

test("a janela do negócio ganho: valor, a receber ou recebido (só quem opera o Financeiro), data e forma (melhorias-72)", () => {
  const hoje = "2026-11-15";
  assert.deepEqual(lerGanho({ valor: "1.290,50", situacao: "a_receber", data: "10/12/2026", forma: "boleto" }, hoje, false),
    { ok: true, valor: { valor: 129050, recebido: false, data: "2026-12-10", forma: "boleto" } });
  assert.deepEqual(lerGanho({ valor: 500 }, hoje, false), { ok: true, valor: { valor: 50000, recebido: false, data: hoje, forma: "pix" } });
  assert.deepEqual(lerGanho({ valor: "500", situacao: "recebido", forma: "cartao" }, hoje, true), { ok: true, valor: { valor: 50000, recebido: true, data: hoje, forma: "cartao" } });
  const erros: [Record<string, unknown>, boolean, RegExp][] = [
    [{ valor: "500", situacao: "recebido" }, false, new RegExp(SO_FINANCEIRO_RECEBE.slice(0, 30))],
    [{ valor: "500", situacao: "recebido", data: "2026-11-16" }, true, /depois de hoje/],
    [{ valor: "0" }, true, /valor fechado/], [{ valor: "-3" }, true, /valor fechado/], [{}, true, /valor fechado/],
    [{ valor: "10", forma: "cheque-voador" }, true, /forma de pagamento/], [{ valor: "10", situacao: "talvez" }, true, /recebido agora ou a receber/],
    [{ valor: "10", data: "2040-01-01" }, true, /dez anos/], [{ valor: "10", data: "31/02/2026" }, true, /Vencimento inválid/],
  ];
  for (const [b, pode, re] of erros) { const r = lerGanho(b, hoje, pode); assert.ok(!r.ok && re.test(r.erro), JSON.stringify(b)); }
});

test("a receita do negócio: uma chave por negócio e a descrição com a forma", () => {
  assert.equal(chaveDoNegocio(42), "negocio:42");
  assert.equal(descricaoDoGanho("  Ponto   da Picanha ", "pix"), "Negócio ganho: Ponto da Picanha (Pix)");
  assert.equal(descricaoDoGanho("", "boleto"), "Negócio ganho: cliente (Boleto)");
  assert.ok(descricaoDoGanho("x".repeat(300), "pix").length <= 140);
});

test("o que os clientes pagam ao JOE: só as cobranças pagas, em centavos, no dia do pagamento (nunca depois de hoje)", () => {
  const pagas = mensalidadesPagas([
    { id: "a", status: "RECEIVED", value: 299.9, paymentDate: "2026-11-10" },
    { id: "b", status: "PENDING", value: 299.9, paymentDate: null },
    { id: "c", status: "CONFIRMED", value: 100, paymentDate: null, clientPaymentDate: "2026-11-12" },
    { id: "d", status: "RECEIVED", value: 50, paymentDate: "2026-11-01", deleted: true },
    { id: "e", status: "RECEIVED_IN_CASH", value: 10, paymentDate: "2026-12-01" },
    { id: "f", status: "REFUNDED", value: 10, paymentDate: "2026-11-01" },
  ], "2026-11-15");
  assert.deepEqual(pagas, [{ id: "a", valor: 29990, data: "2026-11-10" }, { id: "c", valor: 10000, data: "2026-11-12" }, { id: "e", valor: 1000, data: "2026-11-15" }]);
  assert.equal(descricaoDaMensalidade("Empresa  X", "Pro", "2026-11-10"), "Mensalidade do JOE — Empresa X (Pro) · 11/2026");
  assert.equal(descricaoDaRecargaNaEmpresa("2 milhões"), "Recarga de créditos de IA do JOE (2 milhões de tokens)");
});
