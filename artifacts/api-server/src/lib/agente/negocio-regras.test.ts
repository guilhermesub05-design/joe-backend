// melhorias-114 — as ferramentas do negócio: o dia e o nome que a pessoa fala.
import { test } from "node:test";
import assert from "node:assert/strict";
import { acharPorNome, diaDe } from "./negocio-regras.ts";

test("o dia falado: hoje, amanhã (com ou sem acento), ontem, AAAA-MM-DD e DD/MM(/AAAA); o que não é dia, null", () => {
  const hoje = "2026-12-06";
  assert.equal(diaDe(undefined, hoje), hoje);
  assert.equal(diaDe("Hoje", hoje), hoje);
  assert.equal(diaDe("amanhã", hoje), "2026-12-07");
  assert.equal(diaDe("AMANHA", hoje), "2026-12-07");
  assert.equal(diaDe("depois de amanhã", hoje), "2026-12-08");
  assert.equal(diaDe("ontem", hoje), "2026-12-05");
  assert.equal(diaDe("2026-12-24", hoje), "2026-12-24");
  assert.equal(diaDe("24/12", hoje), "2026-12-24");
  assert.equal(diaDe("5/1/27", hoje), "2027-01-05");
  assert.equal(diaDe("31/02", hoje), null);
  assert.equal(diaDe("sábado que vem", hoje), null);
});

test("o nome falado: igual, começa com ou contém, sem acento nem maiúscula; dois que servem pedem para escolher", () => {
  const servicos = [{ nome: "Corte social (máquina e tesoura)" }, { nome: "Barba" }, { nome: "Corte + Barba" }, { nome: "Pézinho" }];
  const nome = (x: { nome: string }) => x.nome;
  assert.deepEqual(acharPorNome(servicos, nome, "barba", "serviço"), { item: servicos[1] }, "o igual ganha do que contém");
  assert.deepEqual(acharPorNome(servicos, nome, "corte s", "serviço"), { item: servicos[0] });
  assert.deepEqual(acharPorNome(servicos, nome, "PEZINHO", "serviço"), { item: servicos[3] });
  const dois = acharPorNome(servicos, nome, "corte", "serviço");
  assert.ok("erro" in dois && /mais de um serviço com "corte": Corte social \(máquina e tesoura\), Corte \+ Barba/.test(dois.erro));
  const nada = acharPorNome(servicos, nome, "luzes", "serviço");
  assert.ok("erro" in nada && /Não achei o serviço "luzes"\. Os que existem: Corte social/.test(nada.erro));
  assert.ok("erro" in acharPorNome([], nome, "", "barbeiro"));
});

// melhorias-115 — o JOE faz o CRM: a hora, o valor, o pedaço da agenda e as frases do cartão.
import { faixaDaAgenda, horaFalada, quandoFalado, quandoLegivel, resumoDaReuniao, valorFalado } from "./negocio-regras.ts";

test("a hora e o valor falados; o que não é hora nem valor, null", () => {
  assert.equal(horaFalada("15"), 900);
  assert.equal(horaFalada("15h"), 900);
  assert.equal(horaFalada("15:30"), 930);
  assert.equal(horaFalada("9h05"), 545);
  assert.equal(horaFalada("meio-dia"), 720);
  assert.equal(horaFalada("25:00"), null);
  assert.equal(horaFalada("de tarde"), null);
  assert.equal(valorFalado(1500), 1500);
  assert.equal(valorFalado("1.500"), 1500);
  assert.equal(valorFalado("R$ 1.500,50"), 1500.5);
  assert.equal(valorFalado("2 mil"), 2000);
  assert.equal(valorFalado("3k"), 3000);
  assert.equal(valorFalado("caro"), null);
});

test("o quando em Brasília, a agenda de hoje, de amanhã e da semana, e o cartão da reunião", () => {
  const hoje = "2026-12-24";
  const q = quandoFalado("amanhã", "15h", hoje);
  assert.ok("quando" in q && q.quando.toISOString() === "2026-12-25T18:00:00.000Z");
  assert.equal("quando" in q ? quandoLegivel(q.quando) : "", "sex 25/12 às 15:00");
  assert.ok("erro" in quandoFalado("sábado que vem", "15h", hoje));
  assert.ok("erro" in quandoFalado("amanhã", "de tarde", hoje));
  const semana = faixaDaAgenda("semana", hoje)!;
  assert.equal(semana.de.toISOString(), "2026-12-24T03:00:00.000Z");
  assert.equal(semana.ate.toISOString(), "2026-12-31T03:00:00.000Z");
  assert.equal(faixaDaAgenda(undefined, hoje)!.rotulo, "hoje");
  assert.equal(faixaDaAgenda("amanha", hoje)!.rotulo, "amanhã");
  assert.equal(faixaDaAgenda("qualquer dia", hoje), null);
  assert.equal(resumoDaReuniao({ titulo: "Demo", data: "amanhã", hora: "15:00", duracao_minutos: 45 }, hoje),
    'Reunião "Demo" — sex 25/12 às 15:00 (45 min). O cliente e o vendedor recebem o aviso por e-mail e WhatsApp e, com o Google Agenda conectado, o convite com o Meet.');
  assert.match(resumoDaReuniao({ titulo: "Interna", data: "26/12", hora: "9h", avisar_cliente: false }, hoje), /sáb 26\/12 às 09:00\. Sem aviso ao cliente\.$/);
});
