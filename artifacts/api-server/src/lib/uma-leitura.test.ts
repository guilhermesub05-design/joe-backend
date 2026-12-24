import { test } from "node:test";
import assert from "node:assert/strict";
import { umaLeituraPorVez } from "./uma-leitura.ts";

const dorme = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("leituras iguais ao mesmo tempo viram uma só", async () => {
  const l = umaLeituraPorVez<number, string>();
  let idas = 0;
  const ler = () => l.ler(8, async () => { idas++; await dorme(20); return "ativa"; });
  const r = await Promise.all([ler(), ler(), ler(), ler()]);
  assert.deepEqual(r, ["ativa", "ativa", "ativa", "ativa"]);
  assert.equal(idas, 1);
  // Terminada, a próxima é uma leitura nova (o cache de quem usa decide se precisa).
  await ler();
  assert.equal(idas, 2);
});

test("chaves diferentes não se misturam", async () => {
  const l = umaLeituraPorVez<number, number>();
  const r = await Promise.all([l.ler(1, async () => 10), l.ler(2, async () => 20)]);
  assert.deepEqual(r, [10, 20]);
});

test("erro vale para quem esperava a mesma leitura, e a seguinte tenta de novo", async () => {
  const l = umaLeituraPorVez<number, string>();
  let idas = 0;
  const falha = () => l.ler(1, async () => { idas++; await dorme(10); throw new Error("banco fora"); });
  const r = await Promise.allSettled([falha(), falha()]);
  assert.equal(r.every((x) => x.status === "rejected"), true);
  assert.equal(idas, 1);
  assert.equal(await l.ler(1, async () => "voltou"), "voltou");
});

test("esquecer descarta a leitura em curso e muda a geração", async () => {
  const l = umaLeituraPorVez<number, string>();
  const g0 = l.geracao();
  const velha = l.ler(1, async () => { await dorme(30); return "velha"; });
  l.esquecer(1);
  assert.notEqual(l.geracao(), g0, "a leitura velha sabe que não deve guardar o que leu");
  const nova = l.ler(1, async () => "nova");
  assert.equal(await nova, "nova", "quem chega depois do esquecer não pega a leitura velha");
  assert.equal(await velha, "velha");
  l.esquecer();
  assert.equal(await l.ler(1, async () => "de novo"), "de novo");
});
