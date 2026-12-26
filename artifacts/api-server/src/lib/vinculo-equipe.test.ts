import { test } from "node:test";
import assert from "node:assert/strict";
import { decidirVinculo, cadastrosLivres, normalizarNome, lerPedidoDeVinculo, cargoNaEquipe, loginAoEditarEmail } from "./vinculo-equipe.ts";

const equipe = [
  { id: 1, name: "Carlos Lima", email: "carlos@acme.x" },   // ligado ao login do Carlos
  { id: 2, name: "Bia Souza", email: null },                // livre
  { id: 3, name: "Davi", email: "davi.antigo@acme.x" },     // e-mail de ninguém: livre
  { id: 4, name: "Rafa", email: null },                     // livre
  { id: 5, name: "Rafa", email: "" },                       // livre, mesmo nome do 4
];
const logins = new Set(["carlos@acme.x", "roberto@acme.x"]);
const base = { equipe, emailsComLogin: logins, limite: 10, usados: 5 };

test("normalizarNome ignora acento, caixa e espaços", () => {
  assert.equal(normalizarNome("  José   da SILVA "), "jose da silva");
  assert.equal(normalizarNome(null), "");
});

test("lerPedidoDeVinculo aceita id, novo, nenhum e automático", () => {
  assert.equal(lerPedidoDeVinculo("7"), 7);
  assert.equal(lerPedidoDeVinculo(7), 7);
  assert.equal(lerPedidoDeVinculo("novo"), "novo");
  assert.equal(lerPedidoDeVinculo("nenhum"), "nenhum");
  for (const v of [undefined, null, "", "auto", "abc", -1, 0, 1.5]) assert.equal(lerPedidoDeVinculo(v), null, String(v));
});

test("cadastros livres: sem e-mail, ou com e-mail que não é de nenhum login", () => {
  assert.deepEqual(cadastrosLivres(equipe, logins).map((s) => s.id), [2, 3, 4, 5]);
});

test("já existe cadastro com o e-mail do login: está ligado, qualquer que seja o pedido", () => {
  for (const pedido of [null, "novo", 2] as const) {
    assert.deepEqual(decidirVinculo({ ...base, email: " CARLOS@acme.x ", nome: "x", papel: "vendedor", pedido }), { acao: "ja-ligado", sellerId: 1 });
  }
});

test("automático, vendedor: liga ao único cadastro livre com o mesmo nome", () => {
  assert.deepEqual(decidirVinculo({ ...base, email: "bia@acme.x", nome: "bia  SOUZA", papel: "vendedor", pedido: null }), { acao: "ligar", sellerId: 2 });
});

test("automático, vendedor: dois cadastros com o mesmo nome — não adivinha", () => {
  assert.deepEqual(decidirVinculo({ ...base, email: "rafa@acme.x", nome: "Rafa", papel: "vendedor", pedido: null }), { acao: "escolher", candidatos: [4, 5] });
});

test("automático, vendedor sem parecido: cria, se houver lugar", () => {
  assert.deepEqual(decidirVinculo({ ...base, email: "eva@acme.x", nome: "Eva", papel: "vendedor", pedido: null }), { acao: "criar" });
  assert.deepEqual(decidirVinculo({ ...base, limite: 5, email: "eva@acme.x", nome: "Eva", papel: "vendedor", pedido: null }), { acao: "sem-lugar", limite: 5, usados: 5 });
  assert.deepEqual(decidirVinculo({ ...base, limite: null, usados: 999, email: "eva@acme.x", nome: "Eva", papel: "vendedor", pedido: null }), { acao: "criar" });
});

test("automático não mexe na Equipe para gestor e diretor", () => {
  for (const papel of ["gestor", "diretor", "admin"]) {
    assert.deepEqual(decidirVinculo({ ...base, email: "g@acme.x", nome: "Bia Souza", papel, pedido: null }), { acao: "nada" });
  }
});

test("pedido explícito: um cadastro livre liga; o de outro login ou inexistente é recusado", () => {
  assert.deepEqual(decidirVinculo({ ...base, email: "novo@acme.x", nome: "Qualquer", papel: "gestor", pedido: 3 }), { acao: "ligar", sellerId: 3 });
  assert.equal(decidirVinculo({ ...base, email: "novo@acme.x", nome: "x", papel: "vendedor", pedido: 1 }).acao, "recusar");
  assert.equal(decidirVinculo({ ...base, email: "novo@acme.x", nome: "x", papel: "vendedor", pedido: 99 }).acao, "recusar");
});

test("pedido 'novo' cria (com lugar) e 'nenhum' não liga", () => {
  assert.deepEqual(decidirVinculo({ ...base, email: "g@acme.x", nome: "Bia Souza", papel: "gestor", pedido: "novo" }), { acao: "criar" });
  assert.deepEqual(decidirVinculo({ ...base, limite: 5, email: "g@acme.x", nome: "G", papel: "gestor", pedido: "novo" }), { acao: "sem-lugar", limite: 5, usados: 5 });
  assert.deepEqual(decidirVinculo({ ...base, email: "v@acme.x", nome: "Bia Souza", papel: "vendedor", pedido: "nenhum" }), { acao: "nada" });
});

test("ligar a um cadastro existente não gasta lugar, mesmo com o plano cheio", () => {
  assert.deepEqual(decidirVinculo({ ...base, limite: 5, usados: 5, email: "bia@acme.x", nome: "Bia Souza", papel: "vendedor", pedido: null }), { acao: "ligar", sellerId: 2 });
  assert.deepEqual(decidirVinculo({ ...base, limite: 5, usados: 5, email: "x@acme.x", nome: "x", papel: "vendedor", pedido: 4 }), { acao: "ligar", sellerId: 4 });
});

test("cargo na Equipe segue o papel", () => {
  assert.equal(cargoNaEquipe("vendedor"), "Vendedor");
  assert.equal(cargoNaEquipe("gestor"), "Gestor");
  assert.equal(cargoNaEquipe("qualquer"), "Vendedor");
});

test("issue #5: o login acha o cadastro pelo user_id; o e-mail só vale num cadastro livre e sem ambiguidade", async () => {
  const { cadastroDoLogin } = await import("./vinculo-equipe.ts");
  const equipe = [
    { id: 1, email: "ana@x.com", userId: 10 },
    { id: 2, email: "bia@x.com", userId: null },
    { id: 3, email: "dup@x.com", userId: null },
    { id: 4, email: "dup@x.com", userId: null },
    { id: 5, email: "carla@x.com", userId: 30 },
  ];
  assert.equal(cadastroDoLogin(equipe, 10, "outro-email@x.com"), 1); // trocou o e-mail do login: o id segura
  assert.equal(cadastroDoLogin(equipe, 20, " BIA@x.com "), 2); // ainda sem id: o e-mail liga
  assert.equal(cadastroDoLogin(equipe, 21, "dup@x.com"), null); // dois cadastros com o mesmo e-mail: não adivinha
  assert.equal(cadastroDoLogin(equipe, 22, "carla@x.com"), null); // o cadastro já é de outro login
  assert.equal(cadastroDoLogin(equipe, 23, ""), null);
});

test("editar o e-mail na Equipe não desfaz o vínculo feito pelo id", () => {
  // e-mail novo sem login (ou de login já ligado a outro cadastro, ou de dois logins): fica o login de antes
  assert.equal(loginAoEditarEmail({ atual: 42, doEmailNovo: null, desligar: false }), 42);
  // e-mail novo de um único login livre: passa a ser esse
  assert.equal(loginAoEditarEmail({ atual: 42, doEmailNovo: 77, desligar: false }), 77);
  assert.equal(loginAoEditarEmail({ atual: null, doEmailNovo: 77, desligar: false }), 77);
  // desligar só com o pedido explícito
  assert.equal(loginAoEditarEmail({ atual: 42, doEmailNovo: 77, desligar: true }), null);
  assert.equal(loginAoEditarEmail({ atual: null, doEmailNovo: null, desligar: false }), null);
});
