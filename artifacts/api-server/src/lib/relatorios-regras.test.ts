import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { montarRelatorio, relatorioCsv, numeroCsv, textoCsv, totaisDoRelatorio, dataHoraBr, type LancamentoDoRelatorio } from "./relatorios-regras.ts";

let id = 0;
function l(x: Partial<LancamentoDoRelatorio>): LancamentoDoRelatorio {
  return {
    id: ++id, tipo: "despesa", origem: "manual", descricao: "Conta", categoria: null, valor: 0, taxa: 0, taxaQuem: null,
    vencimento: "2026-10-10", status: "liquidado", liquidadoEm: "2026-10-10", liquidadoPorNome: "Carla",
    recebedorId: null, recebedorNome: null, ...x,
  };
}

// O exemplo do Hub: uma venda de R$ 5.000 com a Fábrica levando R$ 2.000 (taxa de R$ 5 do parceiro),
// mais luz e aluguel pagos no mês.
const doMes = [
  l({ tipo: "receita", origem: "split", descricao: "Venda 1240", valor: 500000, liquidadoEm: "2026-10-05" }),
  l({ origem: "split", descricao: "Repasse para Fábrica XYZ", valor: 199500, taxa: 500, taxaQuem: "parceiro", liquidadoEm: "2026-10-12", recebedorId: 3, recebedorNome: "Fábrica XYZ" }),
  l({ descricao: "Conta de luz", categoria: "Energia", valor: 85000, liquidadoEm: "2026-10-12" }),
  l({ descricao: "Aluguel", categoria: "Aluguel", valor: 300000, liquidadoEm: "2026-10-01" }),
  l({ tipo: "receita", descricao: "Consultoria", valor: 120000, liquidadoEm: "2026-10-20" }),
];
const emAberto = [
  l({ origem: "split", status: "pendente", liquidadoEm: null, descricao: "Repasse para Fábrica XYZ", valor: 50000, vencimento: "2026-10-01", recebedorId: 3, recebedorNome: "Fábrica XYZ" }),
  l({ origem: "split", status: "pendente", liquidadoEm: null, descricao: "Repasse para Parceiro B", valor: 30000, vencimento: "2026-11-05", recebedorId: 4, recebedorNome: "Parceiro B" }),
];

describe("a DRE do mês (regime de caixa)", () => {
  const r = montarRelatorio({ mes: "2026-10", hoje: "2026-10-17", doMes, repassesEmAberto: emAberto, inicial: null, movimentoAntes: 1000000 });
  test("receita, repasses, taxas, despesas e resultado batem no centavo", () => {
    assert.equal(r.dre.receita_bruta, 620000);
    assert.equal(r.dre.repasses, 199500);
    assert.equal(r.dre.taxas, 500);
    assert.equal(r.dre.receita_liquida, 420000);
    assert.equal(r.dre.despesas, 385000);
    assert.equal(r.dre.resultado, 35000);
    assert.equal(r.dre.margem_pontos, 565); // 350 / 6.200 = 5,65%
    assert.deepEqual(r.dre.despesas_por_categoria.map((c) => [c.categoria, c.centavos]), [["Aluguel", 300000], ["Energia", 85000]]);
  });

  test("o resultado é o mesmo que entradas menos saídas do caixa", () => {
    assert.equal(r.dre.resultado, r.fluxo.entradas - r.fluxo.saidas);
  });

  test("contas pagas: tudo o que saiu, com as taxas, em ordem de data", () => {
    assert.equal(r.pagas.n, 3);
    assert.equal(r.pagas.total, 199500 + 500 + 85000 + 300000);
    assert.deepEqual(r.pagas.itens.map((i) => i.descricao), ["Aluguel", "Repasse para Fábrica XYZ", "Conta de luz"]);
    assert.equal(r.pagas.por_categoria[0]!.categoria, "Aluguel");
  });

  test("repasses por parceiro: pago no mês, em aberto e vencidos", () => {
    const f = r.repasses.por_recebedor.find((x) => x.nome === "Fábrica XYZ")!;
    assert.deepEqual({ repassado: f.repassado, taxas: f.taxas, em_aberto: f.em_aberto, vencidos: f.vencidos_n }, { repassado: 199500, taxas: 500, em_aberto: 50000, vencidos: 1 });
    assert.equal(r.repasses.em_aberto, 80000);
    assert.equal(r.repasses.vencidos_n, 1);
    assert.equal(r.taxas.total, 500);
  });

  test("o fluxo diário: começa no movimento anterior e soma dia a dia", () => {
    assert.equal(r.fluxo.abertura, 1000000);
    const d = (dia: string) => r.fluxo.dias.find((x) => x.data === dia)!;
    assert.equal(d("2026-10-01").saldo, 1000000 - 300000);
    assert.equal(d("2026-10-05").saldo, 700000 + 500000);
    assert.equal(d("2026-10-12").saldo, 1200000 - 200000 - 85000);
    assert.equal(r.fluxo.fechamento, 915000 + 120000);
    assert.equal(r.fluxo.dias.length, 31);
  });
});

describe("o saldo inicial no fluxo diário", () => {
  test("informado antes do mês: entra na abertura", () => {
    const r = montarRelatorio({ mes: "2026-10", hoje: "2026-10-17", doMes, repassesEmAberto: [], inicial: { valor: 200000, data: "2026-09-01" }, movimentoAntes: 50000 });
    assert.equal(r.fluxo.abertura, 250000);
  });

  test("informado no meio do mês: antes dele o caixa não é conhecido, e o dia dele já conta", () => {
    const r = montarRelatorio({ mes: "2026-10", hoje: "2026-10-17", doMes, repassesEmAberto: [], inicial: { valor: 1000000, data: "2026-10-12" }, movimentoAntes: 0 });
    const d = (dia: string) => r.fluxo.dias.find((x) => x.data === dia)!;
    assert.equal(r.fluxo.abertura, null);
    assert.equal(d("2026-10-05").saldo, null);
    assert.equal(d("2026-10-12").saldo, 1000000 - 200000 - 85000);
    assert.equal(r.fluxo.fechamento, 715000 + 120000);
  });

  test("informado depois do mês: o mês inteiro fica sem saldo", () => {
    const r = montarRelatorio({ mes: "2026-10", hoje: "2026-10-17", doMes, repassesEmAberto: [], inicial: { valor: 1, data: "2026-11-01" }, movimentoAntes: 0 });
    assert.ok(r.fluxo.dias.every((d) => d.saldo === null));
    assert.equal(r.fluxo.fechamento, null);
  });
});

test("o que é de outro mês ou ainda pendente não entra na DRE", () => {
  const r = montarRelatorio({
    mes: "2026-10", hoje: "2026-10-17", repassesEmAberto: [], inicial: null, movimentoAntes: 0,
    doMes: [l({ tipo: "receita", valor: 100, liquidadoEm: "2026-09-30" }), l({ valor: 100, status: "pendente", liquidadoEm: null })],
  });
  assert.equal(r.dre.receita_bruta, 0);
  assert.equal(r.dre.despesas, 0);
  assert.equal(r.dre.margem_pontos, null);
});

describe("o CSV para o contador", () => {
  const r = montarRelatorio({ mes: "2026-10", hoje: "2026-10-17", doMes, repassesEmAberto: emAberto, inicial: null, movimentoAntes: 0 });
  const csv = relatorioCsv(r, { empresa: "Acme Distribuidora", emitidoEm: new Date("2026-10-17T17:32:00Z"), emitidoPor: "Roberto Lima (Diretor)", codigo: "9F3A-0C21-7B44-E1D0", seloSeq: 128 });

  test("Excel em português: BOM, ponto e vírgula, vírgula decimal", () => {
    assert.ok(csv.startsWith("﻿"));
    assert.ok(csv.includes('"Receita bruta";6200,00'));
    assert.ok(csv.includes('"(-) Repasses a parceiros";-1995,00'));
    assert.ok(csv.includes('"(=) Resultado do mês";350,00'));
    assert.ok(csv.includes('"Código de verificação";"9F3A-0C21-7B44-E1D0";"Registro na trilha";"#128"'));
    assert.ok(csv.includes('"Emitido em";"17/10/2026 14:32 (horário de Brasília)"'));
    assert.ok(csv.split("\r\n").length > 20);
  });

  test("número sem separador de milhar e com sinal", () => {
    assert.equal(numeroCsv(123456789), "1234567,89");
    assert.equal(numeroCsv(-5), "-0,05");
    assert.equal(numeroCsv(0), "0,00");
  });

  test("texto entre aspas e nunca uma fórmula", () => {
    assert.equal(textoCsv('Fornecedor "A"'), '"Fornecedor ""A"""');
    assert.equal(textoCsv("=HYPERLINK(\"x\")"), "\"'=HYPERLINK(\"\"x\"\")\"");
    assert.equal(textoCsv("+55 31"), "\"'+55 31\"");
    assert.equal(textoCsv("@SOMA"), "\"'@SOMA\"");
    assert.equal(textoCsv("linha\nquebrada"), '"linha quebrada"');
  });

  test("os totais que a trilha carimba", () => {
    assert.deepEqual(totaisDoRelatorio(r), { receita_bruta: 620000, repasses: 199500, taxas: 500, despesas: 385000, resultado: 35000, pagas_n: 3, pagas_total: 585000, repasses_em_aberto: 80000 });
  });

  test("hora de Brasília", () => {
    assert.equal(dataHoraBr(new Date("2026-10-17T03:05:00Z")), "17/10/2026 00:05");
  });
});
