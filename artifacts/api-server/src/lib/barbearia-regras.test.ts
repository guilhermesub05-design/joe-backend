import { test } from "node:test";
import assert from "node:assert/strict";
import { PERFIL_PADRAO, KIT, cadeira, calcular, painel, lerPerfil, lerServico, perfilGuardado, servicoGuardado, dadosDoServico, kitQueFalta, type ServicoBarbearia } from "./barbearia-regras.ts";

const degrade = KIT.find((s) => s.nome.startsWith("Corte degradê"))!;

test("o minuto da cadeira desconta a ociosidade (3 cadeiras, 10 h, 26 dias, 70%)", () => {
  const c = cadeira(PERFIL_PADRAO);
  assert.equal(c.minutosProdutivos, 32760);
  assert.ok(Math.abs(c.custoMinuto - 650000 / 32760) < 1e-9);
});

test("corte degradê com barbeiro parceiro e a Lei do Salão-Parceiro: sugerido, lucro, R$/min e ponto de equilíbrio", () => {
  const r = calcular(PERFIL_PADRAO, degrade);
  assert.equal(r.minutos, 45);
  assert.equal(r.custoCadeira, 893);
  assert.equal(r.custoDireto, 1223);
  assert.equal(r.descontos, 7080); // 45 + 2,5 + 6 × 55% + 20
  assert.equal(r.sugerido, 4188);
  assert.equal(r.lucro, 1237);
  assert.equal(r.margemReal, 2474);
  assert.equal(r.porMinuto, 27);
  assert.equal(r.contribuicao, 2130);
  assert.equal(r.equilibrio, 306);
  assert.equal(r.situacao, "saudavel");
  assert.deepEqual(r.partes, { preco: 5000, cadeira: 893, produtos: 330, barbeiro: 2250, impostosTaxas: 290, lucro: 1237 });
});

test("dono na cadeira: a remuneração dele é custo e o imposto incide sobre o preço todo", () => {
  const r = calcular(PERFIL_PADRAO, { ...degrade, atende: "dono" });
  assert.equal(r.sugerido, 4615);
});

test("comissão sobre o valor depois da taxa e dos produtos: o sugerido deixa exatamente a margem", () => {
  const p = { ...PERFIL_PADRAO, baseComissao: "liquido" as const };
  const r = calcular(p, degrade);
  assert.equal(r.sugerido, 3706);
  const noSugerido = calcular(p, { ...degrade, precoCobrado: r.sugerido });
  assert.ok(Math.abs(noSugerido.margemReal! - 2000) <= 1, String(noSugerido.margemReal));
});

test("porcentagens acima de 95%: não há preço possível; preço baixo vira prejuízo", () => {
  assert.equal(calcular(PERFIL_PADRAO, { ...degrade, comissao: 8000 }).sugerido, null);
  const barato = calcular(PERFIL_PADRAO, { ...degrade, precoCobrado: 1500 });
  assert.equal(barato.situacao, "prejuizo");
  assert.equal(barato.equilibrio, 1594);
  assert.equal(calcular(PERFIL_PADRAO, { ...degrade, precoCobrado: 4000 }).situacao, "abaixo");
  assert.equal(calcular(PERFIL_PADRAO, { ...degrade, precoCobrado: null }).situacao, "sem_preco");
});

test("o painel ordena o cardápio por lucro por minuto e resume a barbearia", () => {
  const p = painel(PERFIL_PADRAO, KIT.map((servico, i) => ({ id: i + 1, servico })));
  const porMinuto = p.servicos.map((i) => i.calculo.porMinuto!);
  assert.deepEqual(porMinuto, [...porMinuto].sort((a, b) => b - a));
  assert.equal(p.resumo.comPreco, KIT.length);
  assert.equal(p.resumo.minutosProdutivos, 32760);
  assert.ok(p.resumo.equilibrio! > 0 && p.resumo.lucroMedioMinuto !== null);
});

test("a tela manda texto do jeito que a pessoa digita; o guardado volta igual", () => {
  const lp = lerPerfil({ custosFixos: "6.500,00", cadeiras: "3", horasDia: "10,5", diasMes: 26, ocupacao: "70", imposto: "6", taxaCartao: "2,5", salaoParceiro: true, baseComissao: "cheio" });
  assert.ok(lp.ok && lp.valor.custosFixos === 650000 && lp.valor.horasDia === 1050 && lp.valor.taxaCartao === 250);
  assert.equal(lerPerfil({ custosFixos: "", cadeiras: 3 }).ok, false);
  assert.equal(lerPerfil({ ...PERFIL_PADRAO, custosFixos: "6500", horasDia: "10", ocupacao: "5" }).ok, false);
  const ls = lerServico({ nome: "  Corte   kids ", categoria: "corte", execMin: "25", limpezaMin: "5", produtos: "1,20", cortesia: "", atende: "parceiro", comissao: "40", margem: "20", precoCobrado: "35,00" });
  assert.ok(ls.ok);
  const s = (ls as { valor: ServicoBarbearia }).valor;
  assert.equal(s.nome, "Corte kids");
  assert.deepEqual(servicoGuardado(s.nome, JSON.parse(JSON.stringify(dadosDoServico(s)))), s);
  assert.deepEqual(perfilGuardado(JSON.parse(JSON.stringify(PERFIL_PADRAO))), PERFIL_PADRAO);
  assert.equal(lerServico({ nome: "X", execMin: "0" }).ok, false);
});

test("o kit em 1 clique só traz o que falta", () => {
  assert.equal(kitQueFalta([]).length, KIT.length);
  assert.equal(kitQueFalta(["CORTE DEGRADÊ / NAVALHADO "]).length, KIT.length - 1);
});
