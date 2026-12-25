import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  somarMeses, diasEntreDatas, mesesDeCasa, proximaRenovacao, engajamento, lerSinais, mediana, lerAtualizacaoConta,
  resumoDaCarteira, lerRadarDaIa, textoDoRadar, type ContaParaSinais,
} from "./carteira-regras.ts";

describe("a renovação", () => {
  test("meses com o fim do mês ajustado", () => {
    assert.equal(somarMeses("2026-01-31", 1), "2026-02-28");
    assert.equal(somarMeses("2024-01-31", 1), "2024-02-29");
    assert.equal(somarMeses("2025-10-18", 12), "2026-10-18");
    assert.equal(diasEntreDatas("2026-10-18", "2026-10-20"), 2);
    assert.equal(diasEntreDatas("2026-10-18", "2026-10-01"), -17);
    assert.equal(mesesDeCasa("2026-04-18", "2026-10-18"), 6);
    assert.equal(mesesDeCasa("2026-04-19", "2026-10-18"), 5);
  });
  test("automática: o próximo aniversário do ganho (hoje conta); combinada: a data, mesmo vencida", () => {
    assert.deepEqual(proximaRenovacao("2023-11-05", null, "2026-10-18"), { data: "2026-11-05", automatica: true });
    assert.deepEqual(proximaRenovacao("2025-10-18", null, "2026-10-18"), { data: "2026-10-18", automatica: true });
    assert.deepEqual(proximaRenovacao("2026-10-01", null, "2026-10-18"), { data: "2027-10-01", automatica: true });
    assert.deepEqual(proximaRenovacao("2026-10-01", "2026-09-30", "2026-10-18"), { data: "2026-09-30", automatica: false });
  });
});

test("o engajamento: ativo até 30 dias, morno até 60, frio depois ou sem contato", () => {
  const agora = new Date("2026-10-18T12:00:00Z");
  assert.deepEqual(engajamento(new Date("2026-10-10T12:00:00Z"), agora), { nivel: "ativo", dias: 8 });
  assert.deepEqual(engajamento(new Date("2026-08-28T12:00:00Z"), agora), { nivel: "morno", dias: 51 });
  assert.deepEqual(engajamento(new Date("2026-07-01T12:00:00Z"), agora), { nivel: "frio", dias: 109 });
  assert.deepEqual(engajamento(null, agora), { nivel: "frio", dias: null });
});

describe("os sinais de churn e de upsell", () => {
  const base: ContaParaSinais = { status: "ativo", sentimento: null, mrrCentavos: 100000, ganhoDia: "2025-01-10", renovacao: { data: "2027-01-10", automatica: true }, engaj: { nivel: "ativo", dias: 5 }, csFase: null, csNivel: null, csScore: null };
  test("insatisfeito, sem contato e renovando em breve: risco alto, sem upsell", () => {
    const l = lerSinais({ ...base, sentimento: "negativo", engaj: { nivel: "frio", dias: null }, renovacao: { data: "2026-11-01", automatica: true } }, "2026-10-18", 200000);
    assert.deepEqual(l.risco.sinais.map((s) => s.pontos), [40, 25, 25]);
    assert.equal(l.risco.nivel, "alto");
    assert.equal(l.upsell.sinais.length, 0);
    assert.match(l.risco.sinais[2]!.texto, /Renova em 14 dias/);
  });
  test("satisfeito, antigo, em dia e com MRR abaixo da mediana: upsell alta", () => {
    const l = lerSinais({ ...base, sentimento: "positivo", csFase: "adocao" }, "2026-10-18", 200000);
    assert.equal(l.risco.nivel, "baixo");
    assert.deepEqual(l.upsell.sinais.map((s) => s.pontos), [30, 20, 20, 20, 10]);
    assert.equal(l.upsell.nivel, "alta");
  });
  test("a renovação combinada que passou; a implantação em risco; o cancelado não pontua", () => {
    const l = lerSinais({ ...base, renovacao: { data: "2026-10-01", automatica: false }, csFase: "treinamento", csNivel: "risco", csScore: 30 }, "2026-10-18", 0);
    assert.deepEqual(l.risco.sinais.map((s) => s.pontos), [20, 20]);
    assert.equal(l.risco.nivel, "medio");
    assert.equal(lerSinais({ ...base, status: "cancelado", sentimento: "negativo" }, "2026-10-18", 0).risco.pontos, 0);
    assert.equal(mediana([5, 1, 3]), 3);
    assert.equal(mediana([4, 1, 3, 2]), 3);
    assert.equal(mediana([]), 0);
  });
});

describe("o que a tela manda", () => {
  test("MRR em reais, renovação vazia = automática, cancelar com motivo", () => {
    assert.deepEqual(lerAtualizacaoConta({ mrr: "1.250,50", renovacao_em: "", status: "cancelado", motivo_cancelamento: " Fechou a filial " }, "2026-10-18"),
      { ok: true, valor: { mrrCentavos: 125050, renovacaoEm: null, status: "cancelado", motivoCancelamento: "Fechou a filial" } });
    assert.deepEqual(lerAtualizacaoConta({ responsavel_id: "7", sentimento: "positivo", notas: "ok" }, "2026-10-18"), { ok: true, valor: { responsavelId: 7, sentimento: "positivo", notas: "ok" } });
  });
  test("recusa o que não existe", () => {
    for (const b of [{ mrr: "abc" }, { mrr: "-5" }, { renovacao_em: "2026-02-30" }, { renovacao_em: "2050-01-01" }, { status: "pausado" }, { sentimento: "feliz" }, {}]) {
      assert.equal(lerAtualizacaoConta(b as Record<string, unknown>, "2026-10-18").ok, false, JSON.stringify(b));
    }
  });
});

test("o resumo do topo: MRR ativo, renovações em 30 dias, risco, upsell e o churn do mês", () => {
  const l = (r: "alto" | "medio" | "baixo", u: "alta" | "media" | "baixa") => ({ risco: { pontos: 0, nivel: r, sinais: [] }, upsell: { pontos: 0, nivel: u, sinais: [] } });
  const r = resumoDaCarteira([
    { status: "ativo", mrrCentavos: 100000, canceladoDia: null, renovacao: { data: "2026-11-01" }, leitura: l("alto", "baixa") },
    { status: "ativo", mrrCentavos: 50000, canceladoDia: null, renovacao: { data: "2027-03-01" }, leitura: l("baixo", "alta") },
    { status: "cancelado", mrrCentavos: 30000, canceladoDia: "2026-10-02", renovacao: { data: "2026-12-01" }, leitura: l("baixo", "baixa") },
    { status: "cancelado", mrrCentavos: 20000, canceladoDia: "2026-09-02", renovacao: { data: "2026-12-01" }, leitura: l("baixo", "baixa") },
  ], "2026-10-18");
  assert.deepEqual(r, { mrr_ativo: 150000, clientes_ativos: 2, renovacoes_30: { n: 1, mrr: 100000 }, risco_alto: 1, risco_medio: 0, upsell_alta: 1, churn_mes: { n: 1, mrr: 30000 } });
});

describe("o radar da IA", () => {
  test("lê o JSON (com cerca de código), só contas que existem, sem repetir entre as listas", () => {
    const t = '```json\n{"resumo":"Carteira estável.","churn":[{"conta_id":1,"motivo":"Sem contato","acao":"Ligar"},{"conta_id":99,"motivo":"x","acao":"y"}],"upsell":[{"conta_id":1,"motivo":"dup","acao":"z"},{"conta_id":2,"motivo":"Satisfeito","acao":"Oferecer o plano anual"}]}\n```';
    const r = lerRadarDaIa(t, new Set([1, 2]));
    assert.ok(r.ok);
    if (!r.ok) return;
    assert.deepEqual(r.valor.churn.map((x) => x.conta_id), [1]);
    assert.deepEqual(r.valor.upsell.map((x) => x.conta_id), [2]);
    assert.equal(r.valor.resumo, "Carteira estável.");
  });
  test("recusa texto que não é JSON e resposta vazia", () => {
    assert.equal(lerRadarDaIa("não sei", new Set([1])).ok, false);
    assert.equal(lerRadarDaIa('{"resumo":"","churn":[],"upsell":[]}', new Set([1])).ok, false);
  });
  test("o pedido leva um cliente por linha, com as notas cortadas", () => {
    const t = textoDoRadar([{ conta_id: 3, cliente: "Acme", mrr_reais: 990, meses_de_casa: 8, dias_sem_contato: 12, renova_em_dias: 40, sentimento: "positivo", implantacao: null, notas: "x".repeat(500), sinais_churn: [], sinais_upsell: ["Cliente há 8 meses."] }], "2026-10-18");
    const linha = t.split("\n").find((l) => l.startsWith("{"))!;
    assert.equal(JSON.parse(linha).notas.length, 300);
    assert.match(t, /Clientes ativos analisados: 1/);
  });
});
