// melhorias-116 — a ficha do assado: a dupla quebra, os temperos em % do peso limpo, o sal que o tempero já traz,
// o carvão por kg bruto e a fornada rateada, a embalagem por porção pronta e os alertas. Os números são os dos dois
// documentos do módulo (o lote de 10 kg de cupim e a tabela dos cortes).
import { test } from "node:test";
import assert from "node:assert/strict";
import { CORTES, contaDoAssado, lerAssado, quantidadeLegivel, type Assado } from "./assado-regras.ts";

const ficha = (o: Record<string, unknown>): Assado => {
  const r = lerAssado(o);
  if (!r.ok) throw new Error(r.erro);
  return r.assado;
};
const loteDoDocumento = {
  carne: "Cupim", bruto_kg: "10", preco_kg: "28,00", limpeza_pct: "5", coccao_pct: "30", porcao_g: "500",
  insumos: [
    { nome: "Sal de parrilla", modo: "pct", valor: "2,0", sal_puro: true, preco: "120,00", qtd_compra: "10", unidade_compra: "kg" },
    { nome: "Dry rub", modo: "pct", valor: "1,5", preco: "30,00", qtd_compra: "500", unidade_compra: "g" },
    { nome: "Binder / manteiga", modo: "pct", valor: "1,5", preco: "24,00", qtd_compra: "1", unidade_compra: "kg" },
    { nome: "Carvão", modo: "kg_bruto", valor: "0,45", preco: "44,00", qtd_compra: "8", unidade_compra: "kg" },
    { nome: "Papel butcher", modo: "fixo", valor: "3", unidade: "m", preco: "45,00", qtd_compra: "30", unidade_compra: "m" },
    { nome: "Embalagem", modo: "porcao", valor: "1", unidade: "un", preco: "120,00", qtd_compra: "100", unidade_compra: "un" },
  ],
};

test("o lote de 10 kg do documento: 9,5 kg limpos, 6,65 kg prontos, os gramas de cada tempero e o custo real do kg pronto", () => {
  const c = contaDoAssado(ficha(loteDoDocumento));
  assert.equal(c.limpo, 9500);
  assert.equal(c.pronto, 6650);
  assert.equal(c.rendimento, 6650, "66,5% do bruto");
  assert.equal(c.fc, 150, "FC 1,50");
  assert.deepEqual(c.linhas.map(quantidadeLegivel), ["190 g", "142,5 g", "142,5 g", "4,5 kg", "3 m", "14 un"]);
  assert.deepEqual(c.linhas.map((l) => l.custo), [228, 855, 342, 2475, 450, 1680]);
  assert.equal(c.carne, 28000);
  assert.equal(c.porcoes, 14, "6,65 kg em porções de 500 g: 13 cheias e a sobra de 150 g também vai numa embalagem");
  assert.equal(c.custoLote, 34030);
  assert.equal(c.custoKgPronto, 5117, "R$ 51,17 por kg pronto (o kg cru é R$ 28,00)");
  assert.deepEqual(c.grupos.map((g) => [g.grupo, g.custo]), [["carne", 28000], ["temperos", 1425], ["fogo", 2475], ["embalagem", 2130]]);
  assert.equal(c.sal?.pontos, 200);
  assert.deepEqual(c.alertas, [], "2% de sal está na faixa geral; o carvão pesa 7,3% do custo");
});

test("o sal que o dry rub já traz sai do sal puro: 188 g de sal total, 94 g vêm de 235 g de rub com 40% de sal", () => {
  const c = contaDoAssado(ficha({
    corte: "cupim", bruto_kg: "10", preco_kg: "30", limpeza_pct: "6", coccao_pct: "32",
    insumos: [
      { nome: "Sal puro", modo: "pct", valor: "2", sal_puro: true, preco: "12", qtd_compra: "1", unidade_compra: "kg" },
      { nome: "SPG Texas", modo: "pct", valor: "2,5", sal_pct: "40", preco: "60", qtd_compra: "1", unidade_compra: "kg" },
    ],
  }));
  assert.equal(c.limpo, 9400);
  assert.deepEqual(c.linhas.map(quantidadeLegivel), ["94 g", "235 g"]);
  assert.equal(c.sal?.mg, 188000);
  assert.equal(c.sal?.pontos, 200);
  assert.equal(c.pronto, 6392, "6,39 kg prontos");
  assert.equal(c.fc, 156, "FC 1,56 do cupim");
  assert.deepEqual(c.alertas, []);
});

test("os padrões dos cortes batem com a tabela: o peso limpo, os gramas e o pronto de 10 kg brutos", () => {
  const esperado: Record<string, [number, string[], number]> = {
    cupim: [9400, ["188 g", "141 g", "329 g"], 6392],
    costelao: [9200, ["156,4 g", "110,4 g", "184 g"], 6072],
    costelinha: [9200, ["138 g", "202,4 g", "828 g"], 6716],
    frango: [9700, ["174,6 g", "77,6 g", "1.164 g"], 7275],
  };
  for (const [chave, k] of Object.entries(CORTES)) {
    const c = contaDoAssado(ficha({
      corte: chave, bruto_kg: "10", preco_kg: "20", limpeza_pct: String(k.limpeza[2] / 100), coccao_pct: String(k.coccao[2] / 100),
      insumos: [
        { nome: "Sal puro", modo: "pct", valor: String(k.sal[2] / 100), sal_puro: true, preco: "12", qtd_compra: "1", unidade_compra: "kg" },
        { nome: "Dry rub sem sal", modo: "pct", valor: String(k.rub[2] / 100), preco: "60", qtd_compra: "1", unidade_compra: "kg" },
        { nome: k.liquidoNome, modo: "pct", valor: String(k.liquido[2] / 100), preco: "20", qtd_compra: "1", unidade_compra: "kg" },
      ],
    }));
    assert.deepEqual([c.limpo, c.linhas.map(quantidadeLegivel), c.pronto], esperado[chave], chave);
    assert.deepEqual(c.alertas, [], chave);
  }
});

test("os alertas: sal acima da faixa do corte, o carvão pesado, a fornada rateada e o preço que falta (só na prévia)", () => {
  const salgada = contaDoAssado(ficha({ corte: "costelinha", bruto_kg: "10", preco_kg: "25", limpeza_pct: "8", coccao_pct: "27",
    insumos: [{ nome: "Sal", modo: "pct", valor: "2,2", sal_puro: true, preco: "12", qtd_compra: "1", unidade_compra: "kg" }] }));
  assert.match(salgada.alertas.join(" "), /O sal total está em 2,2% do peso limpo, acima da faixa usual da costelinha \(1,3% a 1,7%\): o lote pode sair salgado\./);
  const fornada = (kg: string) => contaDoAssado(ficha({ bruto_kg: "10", preco_kg: "28", limpeza_pct: "5", coccao_pct: "30",
    insumos: [{ nome: "Lenha do Pit Smoker", modo: "fornada", valor: kg, preco: "85,00" }] }));
  assert.equal(fornada("40").linhas[0]!.custo, 2125, "R$ 85 rateados: 10 de 40 kg");
  assert.equal(fornada("40").fogoPorKg, 213, "R$ 2,13 por kg bruto");
  assert.equal(fornada("10").fogoPorKg, 850, "assando só o lote, R$ 8,50 por kg");
  assert.match(fornada("10").alertas.join(" "), /O carvão e a lenha estão pesando 23,29% do custo/);
  assert.match(fornada("8").alertas.join(" "), /a fornada tem menos carne \(8 kg\) que o lote/);
  const semPreco = { bruto_kg: "10", limpeza_pct: "5", coccao_pct: "30", insumos: [{ nome: "Páprica", modo: "pct", valor: "1" }] };
  const r = lerAssado(semPreco);
  assert.ok(!r.ok && r.erro === "Informe o preço da carne, em reais por kg.");
  const t = lerAssado(semPreco, true);
  assert.ok(t.ok);
  assert.match(contaDoAssado(t.assado).alertas.join(" "), /Falta o preço da carne por kg.*Falta o preço de: Páprica/);
  const o35 = contaDoAssado(ficha(loteDoDocumento), 35_000);
  assert.deepEqual(o35.linhas.slice(0, 3).map(quantidadeLegivel), ["665 g", "498,8 g", "498,8 g"], "o \"vou preparar 35 kg\"");
});
