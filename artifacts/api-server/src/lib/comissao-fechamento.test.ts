import { test } from "node:test";
import assert from "node:assert/strict";
import {
  periodoValido, instantesDoPeriodo, mesPassado, esteMes, ehMesInteiro, nomeDoPeriodo, nomeDoArquivo,
  montarFechamento, csvDoFechamento, separarEmails, emailDoFechamento, dataHoraBr, centavos, MAX_DESTINATARIOS,
  type VendaDoFechamento,
} from "./comissao-fechamento.ts";

const venda = (id: number, quando: string, vendedorId: number, vendedor: string, valor: string, taxa: string, comissao: string, produto: string | null = "Plano Anual"): VendaDoFechamento =>
  ({ id, quando: new Date(quando), vendedorId, vendedor, produto, quantidade: 1, valor, taxa, comissao });

test("período: datas de verdade, início antes do fim, no máximo um ano", () => {
  assert.deepEqual(periodoValido("2026-09-01", "2026-09-30"), { inicio: "2026-09-01", fim: "2026-09-30" });
  assert.deepEqual(periodoValido(" 2026-09-15 ", "2026-09-15"), { inicio: "2026-09-15", fim: "2026-09-15" });
  assert.equal(periodoValido("2026-02-30", "2026-03-01"), null, "30 de fevereiro não existe");
  assert.equal(periodoValido("2026-09-30", "2026-09-01"), null, "fim antes do início");
  assert.equal(periodoValido("01/09/2026", "30/09/2026"), null, "formato brasileiro não é aceito na API");
  assert.equal(periodoValido(undefined, "2026-09-30"), null);
  assert.equal(periodoValido("2025-01-01", "2026-01-02"), null, "mais de um ano");
  assert.ok(periodoValido("2025-01-01", "2025-12-31"));
});

test("os instantes do período são do calendário de Brasília (UTC−3)", () => {
  const { de, ate } = instantesDoPeriodo({ inicio: "2026-09-01", fim: "2026-09-30" });
  assert.equal(de.toISOString(), "2026-09-01T03:00:00.000Z");
  assert.equal(ate.toISOString(), "2026-10-01T02:59:59.999Z");
  // A venda das 22h do dia 30 (Brasília) é 01:00 UTC de 01/10 — e é de setembro.
  const vendaDas22h = new Date("2026-10-01T01:00:00.000Z");
  assert.ok(vendaDas22h >= de && vendaDas22h <= ate);
  // A da 00:30 de 01/10 (Brasília) é de outubro.
  assert.ok(new Date("2026-10-01T03:30:00.000Z") > ate);
});

test("mês passado e este mês, pelo relógio de Brasília", () => {
  assert.deepEqual(mesPassado(new Date("2026-10-03T15:00:00Z")), { inicio: "2026-09-01", fim: "2026-09-30" });
  // 01/10 às 01:00 UTC ainda é 30/09 em Brasília: o mês passado é agosto.
  assert.deepEqual(mesPassado(new Date("2026-10-01T01:00:00Z")), { inicio: "2026-08-01", fim: "2026-08-31" });
  assert.deepEqual(mesPassado(new Date("2026-01-10T12:00:00Z")), { inicio: "2025-12-01", fim: "2025-12-31" });
  assert.deepEqual(mesPassado(new Date("2028-03-05T12:00:00Z")), { inicio: "2028-02-01", fim: "2028-02-29" }, "fevereiro bissexto");
  assert.deepEqual(esteMes(new Date("2026-10-03T15:00:00Z")), { inicio: "2026-10-01", fim: "2026-10-03" });
  assert.deepEqual(esteMes(new Date("2026-10-04T02:00:00Z")), { inicio: "2026-10-01", fim: "2026-10-03" }, "23h de 03/10 em Brasília");
});

test("o nome do período e do arquivo", () => {
  assert.equal(ehMesInteiro({ inicio: "2026-09-01", fim: "2026-09-30" }), true);
  assert.equal(ehMesInteiro({ inicio: "2026-09-01", fim: "2026-09-29" }), false);
  assert.equal(ehMesInteiro({ inicio: "2026-02-01", fim: "2026-02-28" }), true);
  assert.equal(nomeDoPeriodo({ inicio: "2026-09-01", fim: "2026-09-30" }), "setembro de 2026");
  assert.equal(nomeDoPeriodo({ inicio: "2026-03-01", fim: "2026-03-31" }), "março de 2026");
  assert.equal(nomeDoPeriodo({ inicio: "2026-09-01", fim: "2026-09-15" }), "01/09/2026 a 15/09/2026");
  assert.equal(nomeDoPeriodo({ inicio: "2026-09-15", fim: "2026-09-15" }), "15/09/2026");
  assert.equal(nomeDoArquivo({ inicio: "2026-09-01", fim: "2026-09-30" }), "comissoes-2026-09.csv");
  assert.equal(nomeDoArquivo({ inicio: "2026-09-01", fim: "2026-09-15" }), "comissoes-2026-09-01-a-2026-09-15.csv");
});

test("o fechamento soma em centavos, por vendedor, maior comissão primeiro", () => {
  const vendas = [
    venda(3, "2026-09-20T15:00:00Z", 100, "Carlos Acme", "0.10", "10.00", "0.01"),
    venda(2, "2026-09-10T15:00:00Z", 101, "Ana Acme", "1000.00", "5.00", "50.00"),
    venda(1, "2026-09-05T15:00:00Z", 100, "Carlos A.", "0.20", "10.00", "0.02"),
  ];
  const f = montarFechamento({ inicio: "2026-09-01", fim: "2026-09-30" }, vendas);
  assert.deepEqual(f.periodo, { start: "2026-09-01", end: "2026-09-30", nome: "setembro de 2026", mes_inteiro: true });
  assert.deepEqual(f.vendedores.map((v) => [v.sellerName, v.qtd, v.totalVendas, v.totalComissao]), [
    ["Ana Acme", 1, 1000, 50],
    ["Carlos Acme", 2, 0.3, 0.03], // o nome da venda mais nova; 0,1 + 0,2 = 0,3 exato
  ]);
  assert.deepEqual(f.totais, { vendas: 1000.3, comissao: 50.03, qtd: 3 });
  assert.equal(centavos("12.345"), 1235);
  assert.equal(centavos("lixo"), 0);
  const vazio = montarFechamento({ inicio: "2026-09-01", fim: "2026-09-30" }, []);
  assert.deepEqual(vazio.totais, { vendas: 0, comissao: 0, qtd: 0 });
  assert.deepEqual(vazio.vendedores, []);
});

test("a planilha: Excel em português, cada venda em ordem de data e os totais", () => {
  const vendas = [
    venda(2, "2026-10-01T01:00:00Z", 101, "Ana Acme", "1234.50", "5.00", "61.73", "Consultoria; premium"),
    venda(1, "2026-09-05T15:00:00Z", 100, "=HIPERLINK(\"x\")", "100.00", "10", "10.00", null),
  ];
  const f = montarFechamento({ inicio: "2026-09-01", fim: "2026-09-30" }, vendas);
  const csv = csvDoFechamento(vendas, f);
  assert.ok(csv.startsWith("﻿"), "BOM para o Excel ler os acentos");
  const l = csv.slice(1).split("\r\n");
  assert.equal(l[0], "Fechamento de comissões;setembro de 2026");
  assert.equal(l[2], "Data;Vendedor;Produto;Quantidade;Valor da venda (R$);Comissão (%);Comissão (R$)");
  assert.equal(l[3], `05/09/2026 12:00;"'=HIPERLINK(""x"")";Sem produto;1;100,00;10,00;10,00`, "fórmula neutralizada, venda sem produto");
  assert.equal(l[4], `30/09/2026 22:00;Ana Acme;"Consultoria; premium";1;1234,50;5,00;61,73`, "hora de Brasília; ; entre aspas");
  assert.ok(l.includes("TOTAL;2;1334,50;71,73"), l.join("\n"));
  assert.ok(l.includes("Ana Acme;1;1234,50;61,73"));
  const nada = csvDoFechamento([], montarFechamento({ inicio: "2026-09-01", fim: "2026-09-30" }, []));
  assert.match(nada, /Nenhuma venda registrada no período\./);
  assert.match(nada, /TOTAL;0;0,00;0,00/);
});

test("e-mails: separa, tira repetidos e aponta os inválidos", () => {
  assert.deepEqual(separarEmails("financeiro@acme.com.br", "rh@acme.com.br; Financeiro@ACME.com.br\ndiretoria@acme.com"), {
    validos: ["financeiro@acme.com.br", "rh@acme.com.br", "diretoria@acme.com"], invalidos: [],
  });
  assert.deepEqual(separarEmails("fulano", "a@b", "x@y.c", "ok@empresa.com"), { validos: ["ok@empresa.com"], invalidos: ["fulano", "a@b", "x@y.c"] });
  assert.deepEqual(separarEmails(undefined, null, ""), { validos: [], invalidos: [] });
  assert.deepEqual(separarEmails(["a@empresa.com", "a@empresa.com"]), { validos: ["a@empresa.com"], invalidos: [] });
  assert.ok(MAX_DESTINATARIOS >= 5);
});

test("o e-mail do fechamento: assunto, total a pagar, tabela por vendedor e o anexo", () => {
  const vendas = [
    venda(2, "2026-09-10T15:00:00Z", 101, "Ana <b>Acme</b>", "1000.00", "5.00", "50.00"),
    venda(1, "2026-09-05T15:00:00Z", 100, "Carlos Acme", "200.00", "10.00", "20.00"),
  ];
  const f = montarFechamento({ inicio: "2026-09-01", fim: "2026-09-30" }, vendas);
  const e = emailDoFechamento(f, { empresa: "Acme Teste", enviadoPor: "Roberto Acme", mensagem: "Pagar até dia 10.", anexo: "comissoes-2026-09.csv", agora: new Date("2026-10-03T18:20:00Z") });
  assert.equal(e.subject, "Fechamento de comissões — Acme Teste — setembro de 2026");
  assert.match(e.text, /^Fechamento de comissões — Acme Teste\nPeríodo: setembro de 2026 \(01\/09\/2026 a 30\/09\/2026\)\n\nPagar até dia 10\.\n\nComissão a pagar: R\$\s70,00 \(2 vendas, R\$\s1\.200,00 vendidos, 2 vendedores\)\./);
  assert.match(e.text, /• Ana <b>Acme<\/b> — 1 venda, R\$\s1\.000,00 vendidos — comissão R\$\s50,00/);
  assert.match(e.text, /planilha em anexo \(comissoes-2026-09\.csv\)/);
  assert.match(e.text, /Enviado por Roberto Acme pelo JOE em 03\/10\/2026 15:20\.$/);
  assert.ok(!e.text.includes("\n\n\n"), "sem linhas em branco sobrando");
  assert.match(e.html, /Ana &lt;b&gt;Acme&lt;\/b&gt;/, "nome escapado no HTML");
  assert.ok(!e.html.includes("<b>Acme</b>"));
  assert.match(e.html, /Comissão a pagar<\/div>\n<div[^>]*>R\$\s70,00<\/div>/);
  assert.match(e.html, /Pagar até dia 10\./);
  const semVendas = emailDoFechamento(montarFechamento({ inicio: "2026-09-01", fim: "2026-09-15" }, []), { empresa: "", enviadoPor: "", anexo: "x.csv", agora: new Date("2026-10-03T18:20:00Z") });
  assert.equal(semVendas.subject, "Fechamento de comissões — sua empresa — 01/09/2026 a 15/09/2026");
  assert.match(semVendas.text, /Comissão a pagar: R\$\s0,00 \(nenhuma venda registrada no período\)\./);
  assert.match(semVendas.html, /Nenhuma venda registrada no período\./);
  assert.match(semVendas.text, /Enviado por a gestão pelo JOE/);
  const zap = emailDoFechamento(f, { empresa: "Acme Teste", enviadoPor: "Roberto Acme", anexo: null, agora: new Date("2026-10-03T18:20:00Z") });
  assert.ok(!/anexo/.test(zap.text) && !/anexo/.test(zap.html), "no WhatsApp não se fala de anexo");
});

test("data e hora de Brasília", () => {
  assert.equal(dataHoraBr(new Date("2026-10-01T02:59:00Z")), "30/09/2026 23:59");
  assert.equal(dataHoraBr(new Date("2026-01-01T03:00:00Z")), "01/01/2026 00:00");
});
