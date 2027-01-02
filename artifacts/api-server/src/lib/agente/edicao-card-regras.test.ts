import { test } from "node:test";
import assert from "node:assert/strict";
import { diferenca, mexidosDepois, novasEtiquetas, textoDaMudanca } from "./edicao-card-regras.ts";

test("edição do card: só o que muda entra no antes/depois", () => {
  const atual = { valor: "4000.00", listId: 1, etiquetas: ["b", "a"], empresa: "Alfa" };
  const { antes, depois } = diferenca(atual, { valor: 4800, listId: 1, etiquetas: ["a", "b"], empresa: "Alfa" });
  assert.deepEqual(depois, { valor: 4800 });
  assert.deepEqual(antes, { valor: 4000 });
  assert.deepEqual(diferenca(atual, { valor: 4000 }).depois, {});
});
test("etiquetas: acrescenta sem duplicar (maiúscula não importa) e tira", () => {
  assert.deepEqual(novasEtiquetas(["Quente"], ["Prioridade", "quente"], []), ["Quente", "Prioridade"]);
  assert.deepEqual(novasEtiquetas(["Quente", "Prioridade"], [], ["prioridade"]), ["Quente"]);
  assert.deepEqual(novasEtiquetas(null, "A, B", null), ["A", "B"]);
});
test("desfazer: recusa se alguém mexeu depois no mesmo campo", () => {
  assert.deepEqual(mexidosDepois({ valor: "4800.00", listId: 2 }, { valor: 4800, listId: 2 }), []);
  assert.deepEqual(mexidosDepois({ valor: "5000.00", listId: 2 }, { valor: 4800, listId: 2 }), ["valor"]);
});
test("texto da mudança com os nomes da etapa e do dono", () => {
  const t = textoDaMudanca({ valor: 4000, listId: 1, sellerId: null }, { valor: 4800, listId: 2, sellerId: 7 }, { listas: { 1: "Proposta", 2: "Negociação" }, vendedores: { 7: "Vera" } });
  assert.match(t, /Valor: R\$ 4\.000,00 → R\$ 4\.800,00/);
  assert.match(t, /Etapa: Proposta → Negociação/);
  assert.match(t, /Dono: — → Vera/);
});
