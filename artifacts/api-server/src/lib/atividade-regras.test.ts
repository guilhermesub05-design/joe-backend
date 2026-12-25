import { test } from "node:test";
import assert from "node:assert/strict";
import { colunaDoTipo, diasSemContato, inicioDaAtividade, lerMinimoDeDias, montarPainel, quemFez, semContato } from "./atividade-regras.ts";

test("o período: esta semana desde segunda 0h de Brasília, 7 e 30 dias (melhorias-67)", () => {
  // Sexta, 13/11/2026, 19h em Brasília → segunda, 09/11, 0h (03h UTC)
  assert.deepEqual(inicioDaAtividade("semana", new Date("2026-11-13T22:00:00Z")), { periodo: "semana", desde: new Date("2026-11-09T03:00:00Z") });
  // Domingo 23h em Brasília (segunda 02h UTC) ainda é a semana que começou na segunda anterior
  assert.deepEqual(inicioDaAtividade(undefined, new Date("2026-11-16T02:00:00Z")), { periodo: "semana", desde: new Date("2026-11-09T03:00:00Z") });
  assert.deepEqual(inicioDaAtividade("segunda?", new Date("2026-11-09T03:00:00Z")), { periodo: "semana", desde: new Date("2026-11-09T03:00:00Z") });
  assert.deepEqual(inicioDaAtividade("7d", new Date("2026-11-13T22:00:00Z")), { periodo: "7d", desde: new Date("2026-11-06T22:00:00Z") });
  assert.equal(inicioDaAtividade("30d").periodo, "30d");
});

test("quem fez e a coluna de cada registro (melhorias-67)", () => {
  assert.equal(quemFez("Rita Mail · sequência Prospecção fria"), "Rita Mail");
  assert.equal(quemFez("  Beto  Lima "), "Beto Lima");
  for (const ninguem of ["Sistema", "JOE", "", null, "admin"]) assert.equal(quemFez(ninguem), null);
  assert.equal(colunaDoTipo("visita"), "visitas");
  assert.equal(colunaDoTipo("contrato"), "propostas");
  assert.equal(colunaDoTipo("estagio"), "movidos");
  assert.equal(colunaDoTipo("objecao"), null);
});

test("o painel: uma linha por pessoa, as contas, quem está parado e o total da equipe (melhorias-67)", () => {
  const p = montarPainel({
    pessoas: [{ nome: "Rita Mail", papel: "diretor" }, { nome: "Beto Lima", papel: "vendedor" }, { nome: "Carla", papel: "vendedor" }],
    contagens: [
      { quem: "Rita Mail", tipo: "email", n: 5 }, { quem: "Rita Mail · sequência X", tipo: "email", n: 2 }, { quem: "rita mail", tipo: "visita", n: 1 },
      { quem: "Beto Lima", tipo: "ligacao", n: 3 }, { quem: "Beto Lima", tipo: "estagio", n: 4 }, { quem: "Sistema", tipo: "estagio", n: 9 },
      { quem: "Ex-vendedor", tipo: "whatsapp", n: 1 }, { quem: "Beto Lima", tipo: "objecao", n: 2 },
    ],
    sequencias: [{ quem: "Rita Mail", n: 1 }],
    ultimas: [{ quem: "Rita Mail", ultima: "2026-11-13T10:00:00Z" }, { quem: "Rita Mail · sequência X", ultima: "2026-11-13T12:00:00Z" }, { quem: "Carla", ultima: "2026-10-01T10:00:00Z" }, { quem: "Saiu da Equipe", ultima: "2026-11-10T10:00:00Z" }],
  });
  const [rita, beto, ex, carla] = p.linhas;
  assert.deepEqual([rita.nome, rita.emails, rita.visitas, rita.sequencias, rita.total, rita.parado, rita.ultima, rita.papel], ["Rita Mail", 7, 1, 1, 9, false, "2026-11-13T12:00:00.000Z", "diretor"]);
  assert.deepEqual([beto.nome, beto.ligacoes, beto.movidos, beto.total], ["Beto Lima", 3, 4, 7]);
  assert.deepEqual([ex.nome, ex.whatsapp, ex.papel], ["Ex-vendedor", 1, null]);
  assert.deepEqual([carla.nome, carla.total, carla.parado, carla.ultima], ["Carla", 0, true, "2026-10-01T10:00:00.000Z"]);
  assert.equal(p.linhas.length, 4);
  assert.deepEqual([p.equipe.total, p.equipe.emails, p.equipe.movidos], [17, 7, 4]);
});

test("os negócios sem contato: desde o último contato ou a criação, do mais esquecido para o menos (melhorias-67)", () => {
  const agora = new Date("2026-11-13T12:00:00Z");
  assert.equal(diasSemContato("2026-11-03T12:00:00Z", "2026-01-01T00:00:00Z", agora), 10);
  assert.equal(diasSemContato(null, "2026-11-12T00:00:00Z", agora), 1);
  assert.equal(diasSemContato(null, null, agora), null);
  const r = semContato([
    { id: 1, nome: "Ana", empresa: "Cliente SA", valor: "12000", vendedor: "Rita", etapa: "Proposta", ultimo: "2026-11-03T12:00:00Z", criado: "2026-10-01T00:00:00Z" },
    { id: 2, nome: "Zé", empresa: "Zé Ltda", valor: 500, vendedor: null, etapa: null, ultimo: null, criado: "2026-10-14T12:00:00Z" },
    { id: 3, nome: "Bia", empresa: "Bia ME", valor: 900, vendedor: "Beto", etapa: null, ultimo: "2026-11-12T12:00:00Z", criado: "2026-10-01T00:00:00Z" },
    { id: 4, nome: "Lu", empresa: "Lu SA", valor: 30000, vendedor: "Beto", etapa: null, ultimo: "2026-11-03T12:00:00Z", criado: "2026-10-01T00:00:00Z" },
  ], 7, agora);
  assert.equal(r.total, 3);
  assert.deepEqual(r.negocios.map((n) => [n.id, n.dias, n.nunca]), [[2, 30, true], [4, 10, false], [1, 10, false]]);
  assert.equal(lerMinimoDeDias("14"), 14);
  assert.equal(lerMinimoDeDias(5), 7);
});
