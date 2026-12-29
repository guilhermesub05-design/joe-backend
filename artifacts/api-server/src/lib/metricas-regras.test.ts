import { test } from "node:test";
import assert from "node:assert/strict";
import { metricasDoMes, referenciaDoMes, lerMes, type NegocioDaMetrica } from "./metricas-regras.ts";

const agora = new Date("2026-12-10T15:00:00Z"); // dia 10 de um mês de 31 dias
const colunas = [
  { id: 1, position: 0, isWon: false, isLost: false },
  { id: 2, position: 1, isWon: false, isLost: false },
  { id: 9, position: 2, isWon: true, isLost: false },
  { id: 8, position: 3, isWon: false, isLost: true },
];
const neg = (id: number, valor: number, listId: number, closedAt: string | null, sellerId: number | null = 1): NegocioDaMetrica =>
  ({ id, nome: `N${id}`, empresa: `Empresa ${id}`, valor, sellerId, listId, estagio: "x", closedAt: closedAt ? new Date(closedAt) : null });
const vendedores = [{ id: 1, nome: "Ana", cota: 15000 }, { id: 2, nome: "Bruno", cota: 15000 }];
const base = {
  agora, colunas, vendedores, metaDaEmpresa: 50000, mrr: { valor: 12000, informadoEm: new Date("2026-12-01T12:00:00Z") },
  negocios: [
    neg(1, 10000, 9, "2026-12-05T10:00:00Z", 1),
    neg(2, 5000, 9, "2026-12-08T10:00:00Z", 2),
    neg(3, 99000, 9, "2025-03-01T10:00:00Z", 1), // ganho de outro ano: não é deste mês
    neg(4, 20000, 2, null, 1), // aberto, coluna do meio (peso 2/2 = 1)
    neg(5, 30000, 8, "2026-12-09T10:00:00Z", 2), // perdido: fora de tudo
  ],
  vendas: [
    { id: 70, sellerId: 1, produto: "Consultoria", valor: 3000, criadaEm: new Date("2026-12-06T12:00:00Z") },
    { id: 71, sellerId: 2, produto: null, valor: 1000, criadaEm: new Date("2026-11-30T12:00:00Z") }, // mês passado
  ],
};

test("receita do mês = fechado no CRM + vendas avulsas do mês, cada parcela com os seus itens", () => {
  const m = metricasDoMes(base);
  assert.equal(m.mes, "2026-12");
  assert.equal(m.bases.fechado_crm.total, 15000);
  assert.deepEqual(m.bases.fechado_crm.itens.map((i) => i.id), [2, 1]);
  assert.equal(m.bases.vendas_avulsas.total, 3000);
  assert.deepEqual(m.bases.vendas_avulsas.itens.map((i) => [i.tipo, i.id, i.titulo]), [["venda", 70, "Consultoria"]]);
  assert.equal(m.receita_mes, 18000); // nem o ganho de 2025, nem o perdido, nem a venda de novembro
});

test("meta oficial é a da empresa; a soma das cotas vem rotulada e avisa quando difere", () => {
  const m = metricasDoMes(base);
  assert.equal(m.meta.valor, 50000);
  assert.equal(m.meta.soma_das_cotas, 30000);
  assert.equal(m.meta.cotas_diferem_da_meta, true);
  assert.equal(metricasDoMes({ ...base, metaDaEmpresa: 30000 }).meta.cotas_diferem_da_meta, false);
  assert.equal(metricasDoMes({ ...base, metaDaEmpresa: null }).meta.valor, null);
});

test("projeções consideram o realizado: no ritmo e com o funil", () => {
  const m = metricasDoMes(base);
  // 18.000 em 10 dias → 1.800/dia × 21 dias restantes = 37.800 a mais.
  assert.equal(m.projecao.no_ritmo, 55800);
  assert.equal(m.ritmo.projecao_fim_mes, 55800);
  // Aberto: 20.000 na coluna 2 (a última aberta, peso 1). O perdido não entra.
  assert.equal(m.projecao.funil_aberto_ponderado, 20000);
  assert.equal(m.projecao.com_funil, 38000);
});

test("por vendedor: a mesma conta, com a cota de cada um", () => {
  const m = metricasDoMes(base);
  assert.deepEqual(m.por_vendedor.map((v) => [v.nome, v.receita_mes, v.fechado_crm, v.vendas_avulsas, v.pct_da_cota]),
    [["Ana", 13000, 10000, 3000, 86.7], ["Bruno", 5000, 5000, 0, 33.3]]);
});

test("visão do vendedor: só o que é dele, e a cota dele como meta; sem MRR", () => {
  const m = metricasDoMes({ ...base, sellerId: 2 });
  assert.equal(m.de_quem, "vendedor");
  assert.equal(m.receita_mes, 5000);
  assert.equal(m.meta.valor, 15000);
  assert.equal(m.meta.soma_das_cotas, null);
  assert.equal(m.mrr, null);
  assert.deepEqual(m.por_vendedor.map((v) => v.nome), ["Bruno"]);
});

test("MRR vem rotulado como informado", () => {
  const m = metricasDoMes(base);
  assert.equal(m.mrr?.valor, 12000);
  assert.match(m.mrr!.rotulo, /Informado/);
});

test("mês passado fecha sem projetar; corte 'ate' para o resumo da semana", () => {
  const nov = referenciaDoMes(agora, lerMes("2026-11"));
  const m = metricasDoMes({ ...base, agora: nov });
  assert.equal(m.mes, "2026-11");
  assert.equal(m.receita_mes, 1000);
  assert.equal(m.ritmo.dias_restantes, 0);
  assert.equal(m.projecao.no_ritmo, 1000);
  const ate = metricasDoMes({ ...base, ate: new Date("2026-12-07T00:00:00Z") });
  assert.equal(ate.receita_mes, 13000); // o negócio do dia 8 fica de fora
  assert.equal(lerMes("2026-13"), null);
  assert.equal(referenciaDoMes(agora, null), agora);
});

test("issue #5: a linha 'Sem dono' junta o que não é de ninguém da Equipe, e a soma do Ranking fecha com a empresa", () => {
  const m = metricasDoMes({
    ...base,
    negocios: [...base.negocios, neg(6, 4000, 9, "2026-12-07T10:00:00Z", null), neg(7, 2000, 9, "2026-12-07T11:00:00Z", 99)],
    vendas: [...base.vendas, { id: 72, sellerId: 99, produto: "Kit", valor: 500, criadaEm: new Date("2026-12-07T12:00:00Z") }],
  });
  const sem = m.por_vendedor.find((v) => v.id === null);
  assert.deepEqual(sem && [sem.nome, sem.receita_mes, sem.fechado_crm, sem.vendas_avulsas], ["Sem dono", 6500, 6000, 500]);
  assert.equal(m.por_vendedor.reduce((s, v) => s + v.receita_mes, 0), m.receita_mes);
  assert.equal(metricasDoMes(base).por_vendedor.some((v) => v.id === null), false); // sem nada sem dono, sem a linha
  assert.equal(metricasDoMes({ ...base, sellerId: 1, negocios: [...base.negocios, neg(6, 4000, 9, "2026-12-07T10:00:00Z", null)] }).por_vendedor.some((v) => v.id === null), false);
});

test("validação do Charlie: a linha 'Sem dono' aparece com negócio aberto sem dono, mesmo com a receita do mês zerada", () => {
  const m = metricasDoMes({
    agora: new Date("2026-12-15T12:00:00Z"),
    negocios: [{ id: 1, nome: "Lead", empresa: "ACME", valor: 1000, sellerId: null, listId: 1, estagio: "novo", closedAt: null }],
    colunas: [{ id: 1, position: 0, isWon: false, isLost: false }, { id: 2, position: 1, isWon: true, isLost: false }],
    vendas: [], vendedores: [{ id: 7, nome: "Ana", cota: null }], metaDaEmpresa: null, mrr: null,
  });
  const sem = m.por_vendedor.find((v) => v.id === null);
  assert.ok(sem, "a linha Sem dono existe");
  assert.equal(sem!.receita_mes, 0);
  assert.equal(sem!.negocios_sem_dono, 1);
});

test("issue #33: 'sem dono' com uma regra só — total = abertos + ganhos + sem etapa; perdido e da Equipe ficam fora", async () => {
  const { separarSemDono } = await import("./metricas-regras.ts");
  const equipe = new Set([7]), ganho = new Set([30]), perda = new Set([40]);
  const n = (sellerId: number | null, listId: number | null, estagio = "") => ({ sellerId, listId, estagio });
  const r = separarSemDono([
    n(null, 10), n(null, 10), n(99, 20), // 3 abertos (99 saiu da Equipe)
    n(null, 30), // ganho
    n(null, null), // sem etapa
    n(null, 40), // perdido: fora
    n(7, 10), // da Equipe: fora
  ], equipe, ganho, perda);
  assert.deepEqual(r, { total: 5, abertos: 3, ganhos: 1, sem_etapa: 1 });
  assert.equal(r.total, r.abertos + r.ganhos + r.sem_etapa);
});
