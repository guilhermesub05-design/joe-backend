import { test } from "node:test";
import assert from "node:assert/strict";
import {
  segundaDaSemana, semanaAnterior, horaDoResumo, recebeResumo, montarResumo, emailDoResumo, fraseDoMes,
  type NegocioDoResumo,
} from "./resumo-semanal.ts";

test("semana de Brasília: segunda 00:00 (03:00 UTC) a domingo", () => {
  // Segunda, 5/10/2026, 10h de Brasília.
  assert.equal(segundaDaSemana(new Date("2026-10-05T13:00:00Z")).toISOString(), "2026-10-05T03:00:00.000Z");
  // Domingo 4/10, 23h de Brasília (já é segunda em UTC): ainda é a semana anterior.
  assert.equal(segundaDaSemana(new Date("2026-10-05T02:00:00Z")).toISOString(), "2026-09-28T03:00:00.000Z");
  const s = semanaAnterior(new Date("2026-10-05T13:00:00Z"));
  assert.equal(s.chave, "2026-09-28");
  assert.equal(s.inicio.toISOString(), "2026-09-28T03:00:00.000Z");
  assert.equal(s.fim.toISOString(), "2026-10-05T03:00:00.000Z");
});

test("hora do resumo: de segunda às 8h ao fim da terça (Brasília)", () => {
  assert.equal(horaDoResumo(new Date("2026-10-05T10:59:00Z")), false, "segunda 7h59");
  assert.equal(horaDoResumo(new Date("2026-10-05T11:00:00Z")), true, "segunda 8h");
  assert.equal(horaDoResumo(new Date("2026-10-07T02:59:00Z")), true, "terça 23h59");
  assert.equal(horaDoResumo(new Date("2026-10-07T03:00:00Z")), false, "quarta 0h");
  assert.equal(horaDoResumo(new Date("2026-10-09T15:00:00Z")), false, "sexta");
});

test("quem recebe: diretor por padrão, gestor só se ligar, vendedor nunca", () => {
  assert.equal(recebeResumo("diretor", null), true);
  assert.equal(recebeResumo("diretor", false), false);
  assert.equal(recebeResumo("gestor", null), false);
  assert.equal(recebeResumo("gestor", true), true);
  assert.equal(recebeResumo("vendedor", true), false);
  assert.equal(recebeResumo("admin", true), false);
});

const semana = semanaAnterior(new Date("2026-10-05T11:30:00Z")); // 28/09 a 04/10
const d = (s: string) => new Date(s);
const l = (id: number, x: Partial<NegocioDoResumo>): NegocioDoResumo => ({
  id, nome: "N" + id, empresa: "E" + id, valor: 0, listId: 1, estagio: "prospeccao", sellerId: null, closedAt: null,
  criadoEm: d("2026-08-01T15:00:00Z"), ...x,
});
const colunas = [{ id: 1, isWon: false, isLost: false }, { id: 2, isWon: true, isLost: false }, { id: 3, isWon: false, isLost: true }];
const vendedores = new Map([[100, "Carlos"], [101, "Ana"]]);
const negocios = [
  l(1, { listId: 2, valor: 5000, sellerId: 100, closedAt: d("2026-09-29T15:00:00Z") }),  // ganho na semana (setembro)
  l(2, { listId: 2, valor: 8000, sellerId: 101, closedAt: d("2026-10-02T15:00:00Z") }),  // ganho na semana (outubro)
  l(3, { listId: 2, valor: 4000, sellerId: 100, closedAt: d("2026-10-03T15:00:00Z") }),  // ganho na semana (outubro)
  l(4, { listId: 2, valor: 9000, sellerId: 100, closedAt: d("2026-10-05T12:00:00Z") }),  // segunda de manhã: fora da semana
  l(5, { listId: 1, valor: 2000, criadoEm: d("2026-09-30T15:00:00Z") }),                 // novo na semana, sem dono
  l(6, { listId: 1, valor: 30000, sellerId: 101 }),                                       // parado desde agosto
  l(7, { listId: 3, valor: 1000 }),                                                       // perdido: não é parado nem sem dono
];

test("o resumo da semana: ganhos, novos, o mês do domingo, destaque, parados e sem dono", () => {
  const r = montarResumo({ semana, negocios, colunas, vendedores, ultimaAtividade: new Map(), meta: 40000 });
  assert.deepEqual(r.ganhos, { n: 3, valor: 17000 });
  assert.deepEqual(r.novos, { n: 1, valor: 2000 });
  assert.equal(r.mes.nome, "outubro");
  assert.equal(r.mes.receita, 12000, "só outubro, até domingo (o de segunda não entra)");
  assert.equal(r.mes.ritmo.dias_passados, 4);
  assert.deepEqual(r.destaque, { nome: "Carlos", valor: 9000, n: 2 });
  // O de agosto está parado; o novo da semana (5 dias) ainda não.
  assert.equal(r.parados.n, 1);
  assert.deepEqual(r.parados.top.map((p) => [p.empresa, p.vendedor]), [["E6", "Ana"]]);
  assert.equal(r.semDono, 1);
});

test("o e-mail: assunto com as vendas, números, frase do mês e o rodapé de como parar", () => {
  const r = montarResumo({ semana, negocios, colunas, vendedores, ultimaAtividade: new Map(), meta: 40000 });
  const e = emailDoResumo(r, { nome: "Roberto Silva", empresa: "Acme & Cia", link: "https://joeapp.com.br" });
  assert.equal(e.subject, "Resumo da semana — Acme & Cia: 3 vendas (R$ 17.000)");
  assert.match(e.text, /A semana de 28\/09 a 04\/10 na Acme & Cia/);
  assert.match(e.text, /Destaque da semana: Carlos, com 2 vendas \(R\$ 9\.000\)/);
  assert.match(e.text, /Em outubro, até domingo: R\$ 12\.000 — 30% da meta de R\$ 40\.000/);
  assert.match(e.html, /Acme &amp; Cia/, "o nome da empresa vai escapado no HTML");
  assert.doesNotMatch(e.html, /Acme & Cia/);
  assert.match(e.html, /desligue em Meu Perfil/);
  assert.doesNotMatch(e.text, /suporte do JOE/, "sem visita do suporte, nada a dizer");
  const comSuporte = montarResumo({ semana, negocios, colunas, vendedores, ultimaAtividade: new Map(), meta: 40000, visitasDoSuporte: [{ alteracoes: 0 }, { alteracoes: 2 }] });
  assert.match(emailDoResumo(comSuporte, { nome: "R", empresa: "A", link: "x" }).text, /O suporte do JOE acessou a sua empresa 2 vezes nesta semana, com 2 alterações/);
  const soOlhou = montarResumo({ semana, negocios, colunas, vendedores, ultimaAtividade: new Map(), meta: 40000, visitasDoSuporte: [{ alteracoes: 0 }] });
  assert.match(emailDoResumo(soOlhou, { nome: "R", empresa: "A", link: "x" }).text, /acessou a sua empresa 1 vez nesta semana, só para consultar/);
  assert.doesNotMatch(e.text, /Objeções que os clientes/, "sem objeção na semana, nada a dizer");
});

test("o e-mail diz as objeções da semana, contadas por negócio", () => {
  const r = montarResumo({ semana, negocios, colunas, vendedores, ultimaAtividade: new Map(), meta: 40000, objecoesDaSemana: [
    { leadId: 1, categoria: "preco" }, { leadId: 1, categoria: "preco" }, { leadId: 2, categoria: "preco" },
    { leadId: 3, categoria: "decisor" }, { leadId: 4, categoria: "timing" }, { leadId: 5, categoria: "confianca" }, { leadId: 6, categoria: "inventada" },
  ] });
  assert.deepEqual(r.objecoes, { negocios: 6, top: [{ rotulo: "Preço", negocios: 2 }, { rotulo: "Timing", negocios: 1 }, { rotulo: "Decisor", negocios: 1 }] });
  const e = emailDoResumo(r, { nome: "R", empresa: "A", link: "x" });
  assert.match(e.text, /• Objeções que os clientes levantaram na semana: Preço em 2 negócios, Timing em 1, Decisor em 1\. O que cada cliente disse/);
  assert.match(e.html, /Objeções que os clientes levantaram na semana: Preço em 2 negócios/);
});

test("sem meta definida e sem vendas: o resumo não inventa ritmo", () => {
  const r = montarResumo({ semana, negocios: [l(9, { criadoEm: d("2026-09-30T15:00:00Z") })], colunas, vendedores, ultimaAtividade: new Map(), meta: null });
  assert.match(fraseDoMes(r), /meta do mês ainda não foi definida/);
  const e = emailDoResumo(r, { nome: "Bruna", empresa: "Vertex", link: "https://x" });
  assert.equal(e.subject, "Resumo da semana — Vertex: 1 negócio novo");
  const quieta = montarResumo({ semana, negocios: [l(8, { criadoEm: d("2026-07-01T15:00:00Z") })], colunas, vendedores, ultimaAtividade: new Map(), meta: null });
  assert.equal(emailDoResumo(quieta, { nome: "B", empresa: "Vertex", link: "x" }).subject, "Resumo da semana — Vertex: 1 negócio parado");
  const parada = montarResumo({ semana, negocios: [l(8, { listId: 2, closedAt: d("2026-07-01T15:00:00Z") })], colunas, vendedores, ultimaAtividade: new Map(), meta: null });
  assert.equal(emailDoResumo(parada, { nome: "B", empresa: "Vertex", link: "x" }).subject, "Resumo da semana — Vertex: semana sem movimento");
  assert.match(e.text, /Nenhuma venda fechada na semana/);
  const comMeta = montarResumo({ semana, negocios: [l(9, {})], colunas, vendedores, ultimaAtividade: new Map(), meta: 50000 });
  assert.match(fraseDoMes(comMeta), /Assim que o primeiro negócio for ganho/);
});

test("semana que fecha o mês: 'outubro fechou em…'", () => {
  const s = semanaAnterior(new Date("2026-11-02T12:00:00Z")); // 26/10 a 01/11
  const r = montarResumo({
    semana: semanaAnterior(new Date("2026-11-09T12:00:00Z")), // 02/11 a 08/11 — mês de novembro
    negocios: [l(1, { listId: 2, valor: 1000, closedAt: d("2026-11-03T15:00:00Z") })], colunas, vendedores, ultimaAtividade: new Map(), meta: 10000,
  });
  assert.equal(r.mes.nome, "novembro");
  assert.equal(s.chave, "2026-10-26");
  const fimDeMes = montarResumo({
    semana: { inicio: d("2026-05-25T03:00:00Z"), fim: d("2026-06-01T03:00:00Z"), chave: "2026-05-25" }, // termina domingo 31/05
    negocios: [l(1, { listId: 2, valor: 6000, closedAt: d("2026-05-20T15:00:00Z") })], colunas, vendedores, ultimaAtividade: new Map(), meta: 10000,
  });
  assert.match(fraseDoMes(fimDeMes), /^Maio fechou em R\$ 6\.000: 60% da meta de R\$ 10\.000\.$/);
});
