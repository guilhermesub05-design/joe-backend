import { test } from "node:test";
import assert from "node:assert/strict";
import { ritmoDoMes, passosIniciais, painelDoVendedor, ehGanho, noMesDe, type LeadDoPainel } from "./painel.ts";

const agora = new Date("2026-10-10T15:00:00Z"); // dia 10 de um mês de 31

test("ritmo: a conta de sempre quando há meta e já houve venda", () => {
  const r = ritmoDoMes(10000, 31000, true, agora);
  assert.equal(r.dias_passados, 10);
  assert.equal(r.dias_no_mes, 31);
  assert.equal(r.dias_restantes, 21);
  assert.equal(r.ritmo_diario, 1000);
  assert.equal(r.projecao_fim_mes, 31000);
  assert.equal(r.pct_projetado, 100);
  assert.equal(r.status, "on_track");
  assert.equal(ritmoDoMes(5000, 31000, true, agora).status, "behind");
  assert.equal(ritmoDoMes(5000, 31000, true, agora).ritmo_necessario_diario, Math.round(26000 / 21));
});

test("ritmo: sem meta definida é 'sem meta', nunca 'abaixo do ritmo'", () => {
  assert.equal(ritmoDoMes(0, null, false, agora).status, "sem_meta");
  assert.equal(ritmoDoMes(0, 0, true, agora).status, "sem_meta");
  assert.equal(ritmoDoMes(0, null, false, agora).pct_projetado, null);
});

test("ritmo: com meta, mas nenhuma venda na história, é 'começando'", () => {
  assert.equal(ritmoDoMes(0, 50000, false, agora).status, "sem_vendas");
  // Já vendeu antes e este mês está zerado: aí sim é abaixo do ritmo.
  assert.equal(ritmoDoMes(0, 50000, true, agora).status, "behind");
});

test("ritmo: último dia do mês sem bater a meta pede o que falta de uma vez", () => {
  const r = ritmoDoMes(1000, 5000, true, new Date("2026-10-31T20:00:00Z"));
  assert.equal(r.dias_restantes, 0);
  assert.equal(r.ritmo_necessario_diario, 4000);
});

test("primeiros passos: na ordem, e o WhatsApp só quando o plano tem", () => {
  const nova = passosIniciais({ vendedores: 0, pessoas: 1, clientes: 0, negocios: 0, metaDefinida: false, whatsapp: false });
  assert.deepEqual(nova.map((p) => p.chave), ["equipe", "convite", "base", "meta", "whatsapp"]);
  assert.ok(nova.every((p) => !p.feito));
  const pronta = passosIniciais({ vendedores: 2, pessoas: 3, clientes: 0, negocios: 5, metaDefinida: true, whatsapp: null });
  assert.deepEqual(pronta.map((p) => p.chave), ["equipe", "convite", "base", "meta"]);
  assert.ok(pronta.every((p) => p.feito));
});

test("ganho pela coluna; sem coluna de ganhos, pelo estágio; mês em UTC", () => {
  assert.equal(ehGanho({ listId: 9, estagio: "prospeccao" }, new Set([9])), true);
  assert.equal(ehGanho({ listId: 1, estagio: "ganho" }, new Set([9])), false);
  assert.equal(ehGanho({ listId: null, estagio: "ganho" }, new Set()), true);
  assert.equal(noMesDe(new Date("2026-10-01T00:30:00Z"), agora), true);
  assert.equal(noMesDe(new Date("2026-09-30T23:59:00Z"), agora), false);
  assert.equal(noMesDe(null, agora), false);
});

test("painel do vendedor: o mês, o aberto, o parado e a posição — só com os negócios dele", () => {
  const dia = (d: string) => new Date(d);
  const l = (id: number, listId: number | null, valor: number, extra: Partial<LeadDoPainel> = {}): LeadDoPainel => ({
    id, nome: "N" + id, empresa: "E" + id, valor, listId, estagio: "prospeccao", closedAt: null, criadoEm: dia("2026-09-01T12:00:00Z"), ...extra,
  });
  const colunas = [
    { id: 1, title: "Entrada", color: "#0ff", isWon: false, isLost: false },
    { id: 2, title: "Proposta", color: "#ff0", isWon: false, isLost: false },
    { id: 3, title: "Ganhos", color: "#0f0", isWon: true, isLost: false },
    { id: 4, title: "Perdidos", color: "#f00", isWon: false, isLost: true },
  ];
  const leads = [
    l(10, 1, 1000),                                                      // aberto, parado desde a criação
    l(11, 2, 50000),                                                     // aberto, com atividade recente
    l(12, 3, 8000, { closedAt: dia("2026-10-05T15:00:00Z") }),           // ganho no mês
    l(13, 3, 3000, { closedAt: dia("2026-08-05T15:00:00Z") }),           // ganho em outro mês
    l(14, 3, 9000),                                                      // ganho sem data (importado)
    l(15, 4, 7000),                                                      // perdido
  ];
  const p = painelDoVendedor({
    sellerId: 100, nome: "Carlos", meta: 31000, leads, colunas,
    ultimaAtividade: new Map([[11, dia("2026-10-09T12:00:00Z").getTime()]]),
    receitaDoMesPorVendedor: new Map([[100, 8000], [101, 20000], [102, 0]]),
    agora,
  });
  assert.deepEqual(p.mes, { receita: 8000, ganhos: 1 });
  assert.deepEqual(p.aberto, { negocios: 2, valor: 51000 }, "perdido e ganho não são abertos");
  assert.deepEqual(p.total, { negocios: 6, ganhos: 3, win_rate: 50 });
  assert.equal(p.ritmo.status, "behind");
  assert.deepEqual(p.parados.map((x) => x.id), [10], "só o aberto sem atividade há 7 dias");
  assert.equal(p.parados[0].lista, "Entrada");
  assert.deepEqual(p.posicao, { lugar: 2, de: 3 });
  assert.deepEqual(p.funil.map((c) => [c.title, c.count, c.valor]), [["Entrada", 1, 1000], ["Proposta", 1, 50000], ["Ganhos", 3, 20000], ["Perdidos", 1, 7000]]);
});

test("painel do vendedor novo: sem negócios, sem meta, sem ranking", () => {
  const p = painelDoVendedor({
    sellerId: 7, nome: "Novo", meta: 0, leads: [], colunas: [], ultimaAtividade: new Map(),
    receitaDoMesPorVendedor: new Map([[7, 0], [8, 0]]), agora,
  });
  assert.equal(p.vendedor.meta, null);
  assert.equal(p.total.win_rate, null);
  assert.equal(p.ritmo.status, "sem_meta");
  assert.equal(p.posicao, null);
  assert.equal(p.parados_total, 0);
});
