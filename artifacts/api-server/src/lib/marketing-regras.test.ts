import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  slugUtm, lerUtm, lerCampanha, centavosDoTexto, dataDoCsv, linhasDoCsv, lerCsvDeAnuncios, lerGasto, lerPeriodo,
  indicadores, lerLeadDaCaptura, linkComUtm,
} from "./marketing-regras.ts";
import { DEPARTAMENTOS, MODULOS, chavesAjustaveis } from "./permissoes.ts";

describe("a utm_campaign", () => {
  test("sugerida a partir do nome, sem acento e sem espaço", () => {
    assert.equal(slugUtm("Black Friday — Leads 2026"), "black-friday-leads-2026");
    assert.equal(slugUtm("  Promoção de Verão!! "), "promocao-de-verao");
    assert.equal(slugUtm("   "), "");
  });
  test("guardada em minúsculas; vazia vira null", () => {
    assert.equal(lerUtm(" Black-Friday "), "black-friday");
    assert.equal(lerUtm(""), null);
  });
  test("a campanha: nome, canal conhecido e a utm (a dada ou a do nome)", () => {
    assert.deepEqual(lerCampanha({ nome: "Black Friday", canal: "google_ads" }), { ok: true, valor: { nome: "Black Friday", canal: "google_ads", utmCampaign: "black-friday", ativa: true } });
    assert.deepEqual(lerCampanha({ nome: "X", canal: "meta_ads", utm_campaign: "BF_2026" }), { ok: true, valor: { nome: "X", canal: "meta_ads", utmCampaign: "bf_2026", ativa: true } });
    assert.equal(lerCampanha({ nome: "", canal: "google_ads" }).ok, false);
    assert.equal(lerCampanha({ nome: "X", canal: "orkut" }).ok, false);
  });
});

describe("o valor e o dia do CSV", () => {
  test("vírgula ou ponto decimal, milhar, R$", () => {
    for (const [t, c] of [["1.234,56", 123456], ["1,234.56", 123456], ["R$ 1234.5", 123450], ["12,5", 1250], ["1.234", 123400], ["1,234", 123400], ["0,00", 0], ["99.90", 9990], ["1.234.567", 123456700], ["2,345", 234500], ["7", 700]] as const) {
      assert.equal(centavosDoTexto(t), c, t);
    }
    for (const t of ["", "--", "abc"]) assert.equal(centavosDoTexto(t), null, t);
  });
  test("ISO, dd/mm/aaaa, por extenso em português e em inglês", () => {
    assert.equal(dataDoCsv("2026-10-01"), "2026-10-01");
    assert.equal(dataDoCsv("01/10/2026"), "2026-10-01");
    assert.equal(dataDoCsv("1 de out. de 2026"), "2026-10-01");
    assert.equal(dataDoCsv("Oct 1, 2026", true), "2026-10-01");
    assert.equal(dataDoCsv("10/31/2026", true), "2026-10-31");
    assert.equal(dataDoCsv("31/02/2026"), null);
  });
  test("aspas, separador ponto e vírgula e BOM", () => {
    assert.deepEqual(linhasDoCsv('﻿a;b\n"x;1";"di""z"\n'), [["a", "b"], ["x;1", 'di"z']]);
  });
});

describe("o CSV do Google Ads e do Meta Ads", () => {
  test("Google Ads em português: título antes do cabeçalho, total no fim, mesmo dia somado", () => {
    const csv = "Relatório de campanhas\n1 de outubro de 2026 - 2 de outubro de 2026\nCampanha,Dia,Custo\nBlack Friday,2026-10-01,\"120,50\"\nBlack Friday,2026-10-01,\"9,50\"\nInstitucional,2026-10-02,80\nTotal: conta,,\"210,00\"\n";
    const r = lerCsvDeAnuncios(csv, null);
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.deepEqual(r.valor.linhas, [{ campanha: "Black Friday", data: "2026-10-01", centavos: 13000 }, { campanha: "Institucional", data: "2026-10-02", centavos: 8000 }]);
    assert.equal(r.valor.ignoradas, 1);
    assert.equal(r.valor.canalProvavel, "google_ads");
  });
  test("Meta Ads em inglês, sem a coluna de dia: o dia escolhido", () => {
    const csv = "Campaign name,Reach,Amount spent (BRL)\nLeads Outubro,1200,1234.56\n";
    const sem = lerCsvDeAnuncios(csv, null);
    assert.equal(sem.ok, false);
    const r = lerCsvDeAnuncios(csv, "2026-10-15");
    assert.ok(r.ok && r.valor.linhas.length === 1 && r.valor.linhas[0]!.centavos === 123456 && r.valor.linhas[0]!.data === "2026-10-15" && r.valor.canalProvavel === "meta_ads");
  });
  test("Meta Ads em português, com o dia", () => {
    const r = lerCsvDeAnuncios("Nome da campanha;Dia;Valor usado (BRL)\nLeads Outubro;2026-10-03;45,10\n", null);
    assert.ok(r.ok && r.valor.linhas[0]!.centavos === 4510 && r.valor.canalProvavel === "meta_ads");
  });
  test("sem as colunas: explica o que exportar", () => {
    const r = lerCsvDeAnuncios("nome,email\na,b\n", null);
    assert.ok(!r.ok && /Campanha, Dia e Custo/.test(r.erro));
  });
});

describe("o gasto lançado e o período", () => {
  test("gasto: campanha, dia que já passou e valor positivo", () => {
    assert.deepEqual(lerGasto({ campanha_id: "3", data: "2026-10-10", valor: "350,00" }, "2026-10-17"), { ok: true, valor: { campanhaId: 3, data: "2026-10-10", centavos: 35000 } });
    assert.equal(lerGasto({ campanha_id: "3", data: "2026-10-18", valor: "1" }, "2026-10-17").ok, false);
    assert.equal(lerGasto({ campanha_id: "3", valor: "0" }, "2026-10-17").ok, false);
    assert.equal(lerGasto({ valor: "10" }, "2026-10-17").ok, false);
  });
  test("período: o mês corrente por padrão; até um ano", () => {
    assert.deepEqual(lerPeriodo({}, "2026-10-17"), { ok: true, valor: { de: "2026-10-01", ate: "2026-10-17" } });
    assert.equal(lerPeriodo({ de: "2025-01-01", ate: "2026-10-17" }, "2026-10-17").ok, false);
    assert.equal(lerPeriodo({ de: "2026-10-10", ate: "2026-10-01" }, "2026-10-17").ok, false);
  });
});

test("CPL, CAC e ROAS: divide só quando há com o que dividir", () => {
  assert.deepEqual(indicadores({ investimento: 100000, leads: 40, ganhos: 4, receita: 350000 }), { investimento: 100000, leads: 40, ganhos: 4, receita: 350000, cpl: 2500, cac: 25000, roas_centesimos: 350 });
  assert.deepEqual(indicadores({ investimento: 0, leads: 0, ganhos: 0, receita: 0 }), { investimento: 0, leads: 0, ganhos: 0, receita: 0, cpl: null, cac: null, roas_centesimos: null });
});

describe("a captura do site", () => {
  test("nome e um contato; as UTMs em minúsculas; a empresa cai no nome se vier vazia", () => {
    const r = lerLeadDaCaptura({ nome: " Ana ", email: "ANA@X.COM", utm_campaign: "Black-Friday", utm_source: "Google" });
    assert.ok(r.ok && r.valor.nome === "Ana" && r.valor.email === "ana@x.com" && r.valor.empresa === "Ana" && r.valor.utmCampaign === "black-friday" && r.valor.utmSource === "google");
    assert.equal(lerLeadDaCaptura({ nome: "Ana" }).ok, false);
    assert.equal(lerLeadDaCaptura({ nome: "Ana", email: "não é e-mail" }).ok, false);
    assert.equal(lerLeadDaCaptura({ email: "a@b.com" }).ok, false);
  });
  test("o link com UTM", () => {
    assert.equal(linkComUtm("https://acme.com/oferta?x=1", { source: "Google", medium: "cpc", campaign: "Black Friday" }), "https://acme.com/oferta?x=1&utm_source=google&utm_medium=cpc&utm_campaign=black+friday");
    assert.equal(linkComUtm("javascript:alert(1)", { source: "a", medium: "b", campaign: "c" }), null);
  });
});

test("Departamentos: cada módulo ajustável mora em exatamente um bloco, e só módulos do catálogo", () => {
  const ajustaveis = new Set([...chavesAjustaveis("vendedor"), ...chavesAjustaveis("gestor")].map((m) => m.chave));
  const todos = DEPARTAMENTOS.flatMap((d) => d.modulos);
  const catalogo = new Set(MODULOS.map((m) => m.chave));
  assert.deepEqual(todos.filter((k) => !catalogo.has(k)), [], "módulo que não existe");
  assert.equal(new Set(todos).size, todos.length, "módulo em dois blocos");
  assert.deepEqual([...ajustaveis].filter((k) => !todos.includes(k)), [], "módulo ajustável sem bloco");
});
