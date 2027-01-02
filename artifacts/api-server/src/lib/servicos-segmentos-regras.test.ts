// melhorias-104: os segmentos de Serviços (a Barbearia e os criados no botão "+ Novo segmento").
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  categoriasDoSegmento, codigoDoNome, configComSegmento, configSemSegmento, lerPedidoDeSegmento, lerSegmentosGuardados,
  segmentosDaTela, segmentosQueVe, type Segmento,
} from "./servicos-segmentos-regras.ts";
import { lerConfigDosRamos, ramosComConfig } from "./ramo-regras.ts";

const erro = (v: unknown, existentes: Segmento[] = [], codigo: string | null = null): string => {
  const r = lerPedidoDeSegmento(v, existentes, codigo);
  return r.ok ? "" : r.erro;
};

test("o código sai do nome: sem acento, sem espaço, minúsculo", () => {
  assert.equal(codigoDoNome("Delivery"), "delivery");
  assert.equal(codigoDoNome("  Açaí & Sorvetes  "), "acai-sorvetes");
  assert.equal(codigoDoNome("Pet Shop — Banho e Tosa"), "pet-shop-banho-e-tosa");
});

test("o formulário: nome, ícone da lista, descrição e categorias que existem", () => {
  const ok = lerPedidoDeSegmento({ nome: "  Delivery ", icone: "fa-motorcycle", descricao: " Cardápio e entregas ", ramos: ["geral", "alimentacao", "alimentacao"] }, []);
  assert.ok(ok.ok);
  if (ok.ok) assert.deepEqual([ok.codigo, ok.valor.nome, ok.valor.descricao, ok.valor.ramos], ["delivery", "Delivery", "Cardápio e entregas", ["alimentacao", "geral"]]);
  assert.match(erro({ nome: "D", icone: "fa-motorcycle" }), /pelo menos 2/);
  assert.match(erro({ nome: "1234", icone: "fa-motorcycle" }), /letras/);
  assert.match(erro({ nome: "Delivery", icone: "fa-rocket" }), /ícone/);
  assert.match(erro({ nome: "Delivery", icone: "fa-spa", ramos: ["padaria"] }), /categorias/);
  assert.match(erro({ nome: "Delivery", icone: "fa-spa", descricao: "x".repeat(201) }), /200/);
  for (const nome of ["Barbearia", "Obras", "Serviços", "Produtos"]) assert.match(erro({ nome, icone: "fa-spa" }), /já é usado/);
});

test("nome repetido não passa; editando, o código fica o mesmo mesmo trocando o nome", () => {
  const ex = lerSegmentosGuardados([{ codigo: "delivery", nome: "Delivery", icone: "fa-motorcycle" }, { codigo: "pet", nome: "Pet", icone: "fa-paw" }]);
  assert.match(erro({ nome: "DELIVERY", icone: "fa-spa" }, ex), /Já existe/);
  const mesmo = lerPedidoDeSegmento({ nome: "Delivery", icone: "fa-burger" }, ex, "delivery");
  assert.ok(mesmo.ok && mesmo.codigo === "delivery");
  const outro = lerPedidoDeSegmento({ nome: "Entregas", icone: "fa-motorcycle" }, ex, "delivery");
  assert.ok(outro.ok && outro.codigo === "delivery" && outro.valor.nome === "Entregas");
  assert.match(erro({ nome: "Pet", icone: "fa-spa" }, ex, "delivery"), /Já existe/);
});

test("quem vê: o Master Admin vê todos; a empresa só os prontos e liberados da categoria dela", () => {
  const todos = segmentosDaTela(lerSegmentosGuardados([{ codigo: "delivery", nome: "Delivery", icone: "fa-motorcycle", descricao: "Pedidos", liberado: true }]));
  assert.deepEqual(todos.map((s) => [s.codigo, s.pronto, s.liberado, s.fixo]), [["barbearia", true, true, true], ["restaurante", true, true, true], ["delivery", false, false, false]]);
  assert.deepEqual(segmentosQueVe(todos, null, true).map((s) => s.codigo), ["barbearia", "restaurante", "delivery"]);
  assert.equal(segmentosQueVe(todos, null, true)[2].descricao, "Pedidos");
  assert.deepEqual(segmentosQueVe(todos, null, false).map((s) => s.codigo), ["barbearia", "restaurante"]);
  assert.deepEqual(segmentosQueVe(todos, { servicos: ["produtos", "delivery"] }, false).map((s) => s.codigo), []);
  assert.deepEqual(segmentosQueVe(todos, { servicos: ["barbearia"] }, false).map((s) => s.codigo), ["barbearia"]);
});

test("as categorias do segmento: ele entra e sai da lista de abas de cada uma; apagar tira de todas", () => {
  const cfg = configComSegmento({}, ramosComConfig({}), "delivery", ["alimentacao", "geral"]);
  assert.deepEqual(Object.keys(cfg).sort(), ["alimentacao", "geral"]);
  assert.deepEqual(cfg.alimentacao.servicos, ["produtos", "restaurante", "delivery"]);
  assert.deepEqual(categoriasDoSegmento(ramosComConfig(cfg), "delivery"), ["alimentacao", "geral"]);
  // Gravado, ele passa na leitura como aba extra; sem ele na lista, cai fora sem derrubar a categoria.
  assert.deepEqual(lerConfigDosRamos(cfg, { extras: ["delivery"] }).config.alimentacao.servicos, ["produtos", "restaurante", "delivery"]);
  assert.deepEqual(lerConfigDosRamos(cfg, { tolerante: true }).config.alimentacao.servicos, ["produtos", "restaurante"]);
  assert.match(lerConfigDosRamos(cfg).erros[0], /"delivery" não existe/);
  const menos = configComSegmento(cfg, ramosComConfig(cfg), "delivery", ["geral"]);
  assert.deepEqual(menos.alimentacao.servicos, ["produtos", "restaurante"]);
  assert.deepEqual(configSemSegmento(menos, "delivery").geral.servicos, ["produtos", "preco", "orcamento"]);
});

test("o guardado estragado não derruba a lista", () => {
  assert.deepEqual(lerSegmentosGuardados(null), []);
  const lidos = lerSegmentosGuardados([
    { codigo: "barbearia", nome: "Outra" }, { codigo: "Ruim!", nome: "Ruim" }, { codigo: "pet", nome: "  " },
    { codigo: "pet", nome: "Pet", icone: "fa-inexistente" }, { codigo: "pet", nome: "Pet de novo" },
  ]);
  assert.deepEqual(lidos.map((s) => [s.codigo, s.nome, s.icone, s.liberado]), [["pet", "Pet", "fa-bell-concierge", false]]);
});
