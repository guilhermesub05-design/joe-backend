// melhorias-108 — Central 360º, pacote 1: a Ficha 360º do cliente.
import { test } from "node:test";
import assert from "node:assert/strict";
import { retornoDoCliente } from "./barbearia-retorno-regras.ts";
import {
  situacaoDoCliente, limiteDoVip, aniversarioNoMes, diasParaOAniversario, lerDadosDoCliente, maisFrequentes, bateNaBusca,
} from "./clientes-360-regras.ts";

const HOJE = "2026-12-10";
test("a situação: novo, fiel, em risco e sumido (e quem já marcou o próximo)", () => {
  assert.equal(situacaoDoCliente(null, false), "novo");
  assert.equal(situacaoDoCliente(retornoDoCliente(["2026-12-01"], HOJE), false), "novo");
  assert.equal(situacaoDoCliente(retornoDoCliente(["2026-11-01", "2026-11-22"], HOJE), false), "fiel");
  // Vem a cada 22 dias, a última foi há 28: passou do dia.
  assert.equal(situacaoDoCliente(retornoDoCliente(["2026-10-21", "2026-11-12"], HOJE), false), "em_risco");
  assert.equal(situacaoDoCliente(retornoDoCliente(["2026-10-21", "2026-11-12"], HOJE), true), "fiel", "já marcou o próximo");
  // Veio uma vez há 40 dias: passou dos 30, ainda não sumiu (60).
  assert.equal(situacaoDoCliente(retornoDoCliente(["2026-10-31"], HOJE), false), "em_risco");
  assert.equal(situacaoDoCliente(retornoDoCliente(["2026-09-01"], HOJE), false), "sumido");
  // Ciclo de 45 dias: some depois de 90.
  assert.equal(situacaoDoCliente(retornoDoCliente(["2026-06-01", "2026-07-16", "2026-08-30"], HOJE), false), "sumido");
  assert.equal(situacaoDoCliente(retornoDoCliente(["2026-08-01", "2026-09-15", "2026-10-30"], HOJE), false), "fiel");
});

test("o VIP: os 10% que mais gastaram, com pelo menos 5 clientes", () => {
  assert.equal(limiteDoVip([100, 200, 300]), null);
  assert.equal(limiteDoVip([100, 200, 300, 400, 500]), 500);
  assert.equal(limiteDoVip(Array.from({ length: 30 }, (_, i) => (i + 1) * 100)), 2800);
  assert.equal(limiteDoVip([0, 0, 0, 0, 0, 10]), null);
});

test("o aniversário: no mês, quantos dias faltam (29/02 nos anos sem)", () => {
  assert.equal(aniversarioNoMes({ dia: 25, mes: 12, ano: null }, HOJE), true);
  assert.equal(aniversarioNoMes({ dia: 25, mes: 1, ano: null }, HOJE), false);
  assert.equal(aniversarioNoMes(null, HOJE), false);
  assert.equal(diasParaOAniversario({ dia: 10, mes: 12, ano: 1990 }, HOJE), 0);
  assert.equal(diasParaOAniversario({ dia: 25, mes: 12, ano: null }, HOJE), 15);
  assert.equal(diasParaOAniversario({ dia: 9, mes: 12, ano: null }, HOJE), 364);
  assert.equal(diasParaOAniversario({ dia: 29, mes: 2, ano: null }, "2027-02-27"), 1);
});

test("os dados da ficha: nome, e-mail, aniversário (o ano é opcional) e a preferência", () => {
  const ok = lerDadosDoCliente({ nome: "  João   Pedro ", email: " Joao@Gmail.com ", dia: "15", mes: "3", ano: "", preferencia: "  Não gosta de máquina zero " }, 2026);
  assert.deepEqual(ok, { ok: true, valor: { nome: "João Pedro", email: "joao@gmail.com", aniversario: { dia: 15, mes: 3, ano: null }, preferencia: "Não gosta de máquina zero" } });
  assert.deepEqual(lerDadosDoCliente({ email: "", dia: "", mes: "" }, 2026), { ok: true, valor: { email: null, aniversario: null } });
  assert.deepEqual(lerDadosDoCliente({}, 2026), { ok: true, valor: {} }, "o que não veio fica como estava");
  const erro = (o: unknown) => { const r = lerDadosDoCliente(o, 2026); return r.ok ? "" : r.erro; };
  assert.match(erro({ nome: "J" }), /nome/);
  assert.match(erro({ email: "joao@" }), /e-mail/);
  assert.match(erro({ dia: "31", mes: "4" }), /aniversário/);
  assert.match(erro({ dia: "15" }), /aniversário/);
  assert.match(erro({ dia: "15", mes: "3", ano: "2030" }), /1900 a 2026/);
  assert.equal(lerDadosDoCliente({ dia: "29", mes: "2", ano: "1992" }, 2026).ok, true);
});

test("os mais frequentes e a busca (pelo nome sem acento ou pelo WhatsApp)", () => {
  assert.deepEqual(maisFrequentes(["Lucas", "Rafa", "Lucas", "", "Ana", "Rafa", "Lucas"], 2), [{ nome: "Lucas", vezes: 3 }, { nome: "Rafa", vezes: 2 }]);
  assert.equal(bateNaBusca("joao", "João Pedro", "31911112222"), true);
  assert.equal(bateNaBusca("1111", "João Pedro", "(31) 91111-2222"), true);
  assert.equal(bateNaBusca("12", "João Pedro", "31911112222"), false, "2 números só não buscam pelo telefone");
  assert.equal(bateNaBusca("", "Qualquer", null), true);
  assert.equal(bateNaBusca("maria", "João Pedro", null), false);
});
