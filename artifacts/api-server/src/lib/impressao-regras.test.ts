import { test } from "node:test";
import assert from "node:assert/strict";
import { ascii, escpos, linhasDoTicket, rotear, type Estacao } from "./impressao-regras.ts";

const E = (id: number, nome: string, o: Partial<Estacao> = {}): Estacao => ({ id, nome, largura: 80, categorias: null, padrao: false, ativo: true, vias: 1, corte: true, ...o });
test("roteamento: cada item só na praça dele (praça do produto > categoria > padrão)", () => {
  const ests = [E(1, "Cozinha Quente", { padrao: true }), E(2, "Bar & Bebidas", { categorias: ["Bebidas", "Cervejas"] }), E(3, "Parrilla / Assados"), E(4, "Velha", { ativo: false, categorias: ["Sobremesa"] })];
  const m = rotear([{ qtd: 2, nome: "Cerveja", categoria: "cervejas" }, { qtd: 1, nome: "Picanha", praca: "parrilla / assados" }, { qtd: 1, nome: "Arroz" }, { qtd: 1, nome: "Pudim", categoria: "Sobremesa" }], ests);
  assert.deepEqual([...m.entries()].map(([k, v]) => [k, v.map((i) => i.nome)]), [[2, ["Cerveja"]], [3, ["Picanha"]], [1, ["Arroz", "Pudim"]]]);
});
test("ticket: colunas da bobina (48/32), sem acento, item quebrado com recuo", () => {
  const t = { estacao: "Cozinha", titulo: "Mesa 5", quando: new Date("2027-01-02T15:00:00Z"), itens: [{ qtd: 2, nome: "Picanha na chapa com farofa de ovos e vinagrete da casa", obs: "ao ponto, sem cebola" }] };
  const l58 = linhasDoTicket(t, 58);
  assert.ok(l58.every((l) => l.texto.length <= 32), JSON.stringify(l58));
  assert.equal(l58.filter((l) => l.tipo === "item").length, 2);
  assert.match(l58.find((l) => l.tipo === "obs")!.texto, /> ao ponto/);
  assert.equal(ascii("Açaí à vontade"), "Acai a vontade");
  assert.ok(linhasDoTicket(t, 80).every((l) => l.texto.length <= 48));
});
test("ESC/POS: inicializa, título duplo, corte parcial; uma cópia por via", () => {
  const t = { estacao: "Bar", titulo: "Mesa 2", quando: new Date(), itens: [{ qtd: 1, nome: "Chopp" }] };
  const b = escpos(t, 80, 2, true);
  const s = b.toString("latin1");
  assert.equal(s.split("\x1b@").length - 1, 2);
  assert.equal(s.split("\x1dVB\x00").length - 1, 2);
  assert.ok(s.includes("\x1d!\x11"));
  assert.equal(escpos(t, 80, 1, false).toString("latin1").includes("\x1dV"), false);
});
