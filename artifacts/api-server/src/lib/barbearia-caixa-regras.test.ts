import { test } from "node:test";
import assert from "node:assert/strict";
import {
  comandaDaReferencia, comissaoDoProduto, cruzouOMinimo, inteiro, lerPagamentos, lerProduto, pagaOPix, planoDoFechamento,
  referenciaDaComanda, repassesDaComanda, taxaDoPagamento,
} from "./barbearia-caixa-regras.ts";

test("produto: preço obrigatório, estoque em branco é sem controle, comissão em pontos", () => {
  const ok = lerProduto({ nome: "  Pomada   modeladora ", tipo: "revenda", preco: "39,90", custo: "18", estoque: "12", minimo: "3", comissao: "10" });
  assert.deepEqual(ok, { ok: true, valor: { nome: "Pomada modeladora", tipo: "revenda", preco: 3990, custo: 1800, estoque: 12, minimo: 3, comissao: 1000, duracao: null } });
  // melhorias-107: quantos dias dura (a recompra).
  const dura = lerProduto({ nome: "Pomada", preco: "39,90", duracao: " 45 " });
  assert.equal(dura.ok && dura.valor.duracao, 45);
  assert.equal(lerProduto({ nome: "Pomada", preco: "39,90", duracao: "0" }).ok, false);
  assert.equal(lerProduto({ nome: "Pomada", preco: "39,90", duracao: "1,5" }).ok, false);
  const cafe = lerProduto({ nome: "Café", tipo: "bar", preco: "5", estoque: "", minimo: "4" });
  assert.equal(cafe.ok && cafe.valor.estoque, null);
  assert.equal(cafe.ok && cafe.valor.minimo, 0, "sem controle, sem mínimo");
  assert.equal(lerProduto({ nome: "X", preco: "0" }).ok, false);
  assert.equal(lerProduto({ nome: "", preco: "10" }).ok, false);
  assert.equal(lerProduto({ nome: "X", preco: "10", estoque: "1,5" }).ok, false);
  assert.equal(lerProduto({ nome: "X", preco: "10", comissao: "120" }).ok, false);
});

test("inteiro: vazio é nulo, texto e negativo não valem", () => {
  assert.equal(inteiro("", 0, 10), null);
  assert.equal(inteiro(" 7 ", 0, 10), 7);
  assert.ok(Number.isNaN(inteiro("-1", 0, 10)));
  assert.ok(Number.isNaN(inteiro("11", 0, 10)));
  assert.ok(Number.isNaN(inteiro("2.5", 0, 10)));
});

test("o aviso de estoque sai uma vez: ao cruzar o mínimo, não a cada venda abaixo dele", () => {
  assert.equal(cruzouOMinimo(4, 3, 3), true);
  assert.equal(cruzouOMinimo(3, 2, 3), false);
  assert.equal(cruzouOMinimo(10, 0, 0), true);
  assert.equal(cruzouOMinimo(5, 4, 3), false);
});

test("comissão do produto: sobre o vendido; o dono e quem não tem comissão não recebem", () => {
  assert.equal(comissaoDoProduto(3990, 2, 1000, false), 798);
  assert.equal(comissaoDoProduto(3990, 2, 1000, true), 0);
  assert.equal(comissaoDoProduto(1200, 1, 0, false), 0);
});

test("pagamentos: somam exatamente o devido; um ou vários; o troco não entra", () => {
  const misto = lerPagamentos([{ forma: "pix", valor: "50", pix_id: 7 }, { forma: "credito", valor: "45,90" }], 9590);
  assert.deepEqual(misto, { ok: true, valor: [{ forma: "pix", valor: 5000, pixId: 7 }, { forma: "credito", valor: 4590, pixId: null }] });
  const falta = lerPagamentos([{ forma: "dinheiro", valor: "90" }], 9590);
  assert.equal(falta.ok, false); assert.match(!falta.ok ? falta.erro : "", /Faltam R\$ 5,90/);
  const passa = lerPagamentos([{ forma: "dinheiro", valor: "100" }], 9590);
  assert.equal(passa.ok, false); assert.match(!passa.ok ? passa.erro : "", /passam R\$ 4,10.*troco/);
  assert.equal(lerPagamentos([], 100).ok, false);
  assert.equal(lerPagamentos([{ forma: "cheque", valor: "1" }], 100).ok, false);
  assert.equal(lerPagamentos([{ forma: "debito", valor: "0" }], 0).ok, false);
  const dinheiroComPixId = lerPagamentos([{ forma: "dinheiro", valor: "1", pix_id: 3 }], 100);
  assert.equal(dinheiroComPixId.ok && dinheiroComPixId.valor[0]!.pixId, null, "o pix_id só vale no Pix");
});

test("taxa: dinheiro não paga; cartão e Pix pagam a do perfil", () => {
  assert.equal(taxaDoPagamento({ forma: "dinheiro", valor: 10000 }, 250), 0);
  assert.equal(taxaDoPagamento({ forma: "credito", valor: 10000 }, 250), 250);
  assert.equal(taxaDoPagamento({ forma: "pix", valor: 4590 }, 99), 45);
  assert.equal(taxaDoPagamento({ forma: "debito", valor: 4590 }, 0), 0);
});

test("repasses da comanda: comissão por barbeiro, a caixinha inteira para o escolhido", () => {
  const r = repassesDaComanda([
    { barbeiroId: 1, barbeiroNome: "Lucas", comissao: 2000 },
    { barbeiroId: 2, barbeiroNome: "Rafa", comissao: 0 },
    { barbeiroId: 1, barbeiroNome: "Lucas", comissao: 399 },
    { barbeiroId: null, barbeiroNome: null, comissao: 500 },
  ], { barbeiroId: 2, nome: "Rafa", valor: 1000 });
  assert.deepEqual(r, [
    { barbeiroId: 1, nome: "Lucas", comissao: 2399, caixinha: 0, total: 2399 },
    { barbeiroId: 2, nome: "Rafa", comissao: 0, caixinha: 1000, total: 1000 },
  ]);
  assert.deepEqual(repassesDaComanda([{ barbeiroId: 3, barbeiroNome: "Dono", comissao: 0 }], null), []);
});

test("fechamento: os vales abatem os repasses do mais antigo; o resto é pago", () => {
  const p = planoDoFechamento([{ id: 10, valor: 3000 }, { id: 11, valor: 2500 }, { id: 12, valor: 4000 }], [{ id: 1, aberto: 5000 }, { id: 2, aberto: 1200 }]);
  assert.equal(p.comissoes, 9500); assert.equal(p.descontos, 6200); assert.equal(p.pagar, 3300); assert.equal(p.sobra, 0);
  assert.deepEqual(p.repasses, [
    { id: 10, acao: "abater", valor: 0, abatido: 3000 },
    { id: 11, acao: "abater", valor: 0, abatido: 2500 },
    { id: 12, acao: "reduzir", valor: 3300, abatido: 700 },
  ]);
  assert.deepEqual(p.vales, [{ id: 1, abatido: 5000 }, { id: 2, abatido: 1200 }]);
});

test("fechamento: vale maior que a comissão fica com a sobra para o próximo", () => {
  const p = planoDoFechamento([{ id: 10, valor: 3000 }], [{ id: 1, aberto: 2000 }, { id: 2, aberto: 2500 }]);
  assert.equal(p.pagar, 0); assert.equal(p.descontos, 3000); assert.equal(p.sobra, 1500);
  assert.deepEqual(p.repasses, [{ id: 10, acao: "abater", valor: 0, abatido: 3000 }]);
  assert.deepEqual(p.vales, [{ id: 1, abatido: 2000 }, { id: 2, abatido: 1000 }]);
  const sem = planoDoFechamento([{ id: 10, valor: 3000 }], []);
  assert.deepEqual(sem.repasses, [{ id: 10, acao: "pagar", valor: 3000, abatido: 0 }]);
  assert.equal(sem.pagar, 3000);
});

test("Pix: a referência da comanda vai e volta; pago é recebido e do valor pedido", () => {
  assert.equal(comandaDaReferencia(referenciaDaComanda(42)), 42);
  assert.equal(comandaDaReferencia("joe-proposta-42"), null);
  assert.equal(comandaDaReferencia("joe-comanda-0"), null);
  assert.equal(pagaOPix({ status: "RECEIVED", valor: 45.9 }, 4590), true);
  assert.equal(pagaOPix({ status: "PENDING", valor: 45.9 }, 4590), false);
  assert.equal(pagaOPix({ status: "CONFIRMED", valor: 40 }, 4590), false);
});
