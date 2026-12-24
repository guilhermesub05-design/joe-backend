import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  NUMEROS_VAZIOS, chaveDoMes, mesAnterior, limitesDoMes, rotuloDoMes, lerMes, minutosPoupados, variacao,
  relatorioDeValor, resumoComValorDoMes, blocoDoValor, type NumerosDoMes,
} from "./valor-regras.ts";

const n = (o: Partial<NumerosDoMes>): NumerosDoMes => ({ ...NUMEROS_VAZIOS, ...o });

describe("o mês do relatório (Brasília)", () => {
  test("a virada do mês é à meia-noite de Brasília, não de Greenwich", () => {
    assert.equal(chaveDoMes(new Date("2026-11-01T02:59:00Z")), "2026-10");
    assert.equal(chaveDoMes(new Date("2026-11-01T03:00:00Z")), "2026-11");
    assert.deepEqual(limitesDoMes("2026-10"), { de: new Date("2026-10-01T03:00:00Z"), ate: new Date("2026-11-01T03:00:00Z") });
    assert.deepEqual(limitesDoMes("2026-12").ate, new Date("2027-01-01T03:00:00Z"));
    assert.equal(mesAnterior("2026-01"), "2025-12");
    assert.equal(rotuloDoMes("2026-03"), "março de 2026");
  });
  test("o mês pedido: formato, nada de futuro, no máximo dois anos para trás", () => {
    const agora = new Date("2026-10-23T12:00:00Z");
    assert.equal(lerMes(undefined, agora), "2026-10");
    assert.equal(lerMes("2026-09", agora), "2026-09");
    assert.equal(lerMes("2024-10", agora), "2024-10");
    for (const ruim of ["2026-11", "2024-09", "2026-13", "26-10", "2026-1", "x"]) assert.equal(lerMes(ruim, agora), null, ruim);
  });
});

describe("as contas do relatório", () => {
  test("o tempo poupado e a variação", () => {
    assert.equal(minutosPoupados(n({ reunioesAnalisadas: 4, propostas: 6, mensagensAutomaticas: 30 })), 4 * 25 + 6 * 15 + 30 * 2);
    assert.equal(variacao(150, 100), 50);
    assert.equal(variacao(50, 100), -50);
    assert.equal(variacao(10, 0), null);
  });
  test("os destaques: ganhos com a variação, o múltiplo da mensalidade, as horas e os leads que chegaram sozinhos", () => {
    const r = relatorioDeValor({
      mes: "2026-10", preco: 499, planoNome: "Pro",
      atual: n({ ganhos: 3, valorGanho: 21000, leadsNovos: 20, leadsDoSite: 8, reunioesAnalisadas: 6, propostas: 4, mensagensAutomaticas: 15 }),
      anterior: n({ ganhos: 2, valorGanho: 15000 }),
    });
    assert.deepEqual(r.destaques, [
      "3 negócios ganhos, somando R$ 21.000 (+40% sobre setembro de 2026).",
      "Os negócios ganhos no mês valem 42 vezes a mensalidade do Pro.",
      "Cerca de 4 horas poupadas com o Copilot, as propostas e as mensagens automáticas.",
      "8 dos 20 leads novos chegaram sozinhos, pelo site e pelos anúncios.",
    ]);
    assert.equal(r.horas, 4);
    assert.equal(r.multiplo, 42);
    assert.equal(r.vazio, false);
  });
  test("sem plano pago, sem múltiplo; múltiplo pequeno não aparece; mês parado é vazio", () => {
    assert.equal(relatorioDeValor({ mes: "2026-10", preco: null, planoNome: "Gratuito", atual: n({ ganhos: 1, valorGanho: 9000 }), anterior: NUMEROS_VAZIOS }).multiplo, null);
    assert.equal(relatorioDeValor({ mes: "2026-10", preco: 499, planoNome: "Pro", atual: n({ ganhos: 1, valorGanho: 600 }), anterior: NUMEROS_VAZIOS }).multiplo, null);
    const parado = relatorioDeValor({ mes: "2026-10", preco: 499, planoNome: "Pro", atual: NUMEROS_VAZIOS, anterior: NUMEROS_VAZIOS });
    assert.equal(parado.vazio, true);
    assert.equal(blocoDoValor(parado), null);
  });
  test("1 hora e pouco fica no singular; o bloco do e-mail traz as contas da estimativa e escapa o HTML", () => {
    const r = relatorioDeValor({ mes: "2026-10", preco: 199, planoNome: "Standard", atual: n({ reunioesAnalisadas: 3 }), anterior: NUMEROS_VAZIOS });
    assert.deepEqual(r.destaques, ["Cerca de 1,3 hora poupada com o Copilot, as propostas e as mensagens automáticas."]);
    const b = blocoDoValor(r)!;
    assert.match(b.text, /^O VALOR DO JOE EM OUTUBRO DE 2026\n• Cerca de 1,3 hora/);
    assert.match(b.html, /25 min por reunião analisada/);
  });
});

describe("o valor no resumo semanal", () => {
  test("só no primeiro resumo do mês (dias 1 a 7, Brasília)", () => {
    assert.equal(resumoComValorDoMes(new Date("2026-11-02T11:00:00Z")), true);
    assert.equal(resumoComValorDoMes(new Date("2026-11-08T02:00:00Z")), true, "ainda dia 7 em Brasília");
    assert.equal(resumoComValorDoMes(new Date("2026-11-09T11:00:00Z")), false);
  });
});
