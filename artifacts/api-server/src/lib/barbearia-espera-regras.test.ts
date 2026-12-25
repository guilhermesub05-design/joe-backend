// melhorias-111 — Barbearia: a fila de espera relâmpago.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cabeNoPeriodo, lerEntradaNaEspera, quemRecebeAVaga, msgDaVaga, msgVagaOferecida, type Periodo } from "./barbearia-espera-regras.ts";

test("quem entra na lista: o serviço, com quem (0 = tanto faz), o dia, o período, o nome e o WhatsApp; o campo escondido barra robô", () => {
  const ok = lerEntradaNaEspera({ servico: "4", barbeiro: "0", data: "2026-12-12", periodo: "tarde", nome: " Ana  Paula ", telefone: "(31) 97777-1111" });
  assert.ok(ok.ok);
  if (ok.ok) assert.deepEqual(ok.valor, { servicoId: 4, barbeiroId: 0, data: "2026-12-12", periodo: "tarde", nome: "Ana Paula", telefone: "31977771111" });
  const sem = lerEntradaNaEspera({ servico: 4, data: "2026-12-12", nome: "Ana", telefone: "31977771111" });
  assert.ok(sem.ok && sem.valor.periodo === "qualquer" && sem.valor.barbeiroId === 0, "sem período e sem barbeiro: qualquer hora, tanto faz");
  const base = { servico: 4, barbeiro: 0, data: "2026-12-12", periodo: "manha", nome: "Ana", telefone: "31977771111" };
  assert.match((lerEntradaNaEspera({ ...base, periodo: "madrugada" }) as { erro: string }).erro, /período/);
  assert.match((lerEntradaNaEspera({ ...base, telefone: "" }) as { erro: string }).erro, /WhatsApp/);
  assert.match((lerEntradaNaEspera({ ...base, data: "12/12" }) as { erro: string }).erro, /dia/);
  assert.equal(lerEntradaNaEspera({ ...base, site: "x" }).ok, false);
});

test("o período: manhã até 12:00, tarde até 18:00, noite depois", () => {
  assert.equal(cabeNoPeriodo(11 * 60 + 59, "manha"), true);
  assert.equal(cabeNoPeriodo(12 * 60, "manha"), false);
  assert.equal(cabeNoPeriodo(12 * 60, "tarde"), true);
  assert.equal(cabeNoPeriodo(18 * 60, "tarde"), false);
  assert.equal(cabeNoPeriodo(18 * 60, "noite"), true);
  assert.equal(cabeNoPeriodo(7 * 60, "qualquer"), true);
});

test("quem recebe a vaga: na ordem de chegada, o barbeiro certo (ou tanto faz), o período e quem não tem outra vaga aberta; no máximo 3", () => {
  const e = (id: number, barbeiroId: number | null, periodo: Periodo, criadoEm: number, ofertaAberta = false) => ({ id, barbeiroId, periodo, criadoEm, ofertaAberta });
  const lista = [e(1, 7, "qualquer", 5), e(2, null, "tarde", 1), e(3, 9, "qualquer", 2), e(4, null, "manha", 3), e(5, null, "qualquer", 4, true), e(6, 7, "tarde", 6), e(7, null, "qualquer", 7)];
  assert.deepEqual(quemRecebeAVaga(lista, { barbeiroId: 7, inicio: 15 * 60 }).map((x) => x.id), [2, 1, 6]);
  assert.deepEqual(quemRecebeAVaga(lista, { barbeiroId: 7, inicio: 9 * 60 }).map((x) => x.id), [4, 1, 7]);
  assert.deepEqual(quemRecebeAVaga(lista, { barbeiroId: 9, inicio: 19 * 60 }, 5).map((x) => x.id), [3, 7]);
});

test("as mensagens: a vaga com o link para o cliente; o aviso para a barbearia", () => {
  assert.equal(msgDaVaga({ nome: "Ana Paula", barbearia: "Barbearia do Zé", data: "2026-12-12", inicio: 900, barbeiro: "Lucas", servico: "Corte", link: "https://joeapp.com.br/agendar/ze?vaga=abc" }),
    "Oi, Ana! Abriu um horário na Barbearia do Zé: sáb 12/12 às 15:00 com Lucas (Corte). Quer? Confirme aqui, o primeiro da lista de espera que confirmar fica com ele: https://joeapp.com.br/agendar/ze?vaga=abc");
  assert.match(msgDaVaga({ nome: "Cliente", barbearia: "Barbearia do Zé", data: "2026-12-12", inicio: 900, barbeiro: "Lucas", servico: "Corte", link: null }),
    /^Oi! Abriu um horário na Barbearia do Zé: sáb 12\/12 às 15:00 com Lucas \(Corte\)\. Quer\? Responda esta mensagem/);
  assert.match(msgVagaOferecida("2026-12-12", 900, "Lucas", ["Ana", "Bia"], 0), /^Abriu um horário sáb 12\/12 às 15:00 com Lucas: a vaga foi oferecida a Ana, Bia, da lista de espera\.$/);
  assert.match(msgVagaOferecida("2026-12-12", 900, "Lucas", ["Ana", "Bia"], 2), /Não consegui mandar pelo WhatsApp/);
  assert.match(msgVagaOferecida("2026-12-12", 900, "Lucas", ["Ana", "Bia"], 1), /Para 1, não consegui/);
});
