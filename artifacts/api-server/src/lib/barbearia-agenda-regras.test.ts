import { test } from "node:test";
import assert from "node:assert/strict";
import {
  minutosDe, horaDe, lerBarbeiro, barbeiroGuardado, dadosDoBarbeiro, dataValida, diaDaSemana, somarDias, agoraEmBrasilia,
  instante, diaCurto, horariosDoDia, precoDoHorario, repasseDoHorario, msgServicos, msgConfirmado, msgHorarios, statusEfetivo,
  type Barbeiro,
} from "./barbearia-agenda-regras.ts";
import { PERFIL_PADRAO, KIT } from "./barbearia-regras.ts";

const CARLOS: Barbeiro = {
  nome: "Carlos", especialidade: "Degradê", dono: false, comissao: 4500, dias: [1, 2, 3, 4, 5, 6],
  inicio: 540, fim: 1140, almocoInicio: 720, almocoFim: 780,
};

test("as horas: 09:30 é 570 minutos, e volta", () => {
  assert.equal(minutosDe("09:30"), 570);
  assert.equal(minutosDe(""), null);
  assert.ok(Number.isNaN(minutosDe("24:00")));
  assert.ok(Number.isNaN(minutosDe("9h")));
  assert.equal(horaDe(570), "09:30");
});

test("o barbeiro: o turno, o almoço dentro do turno e pelo menos um dia", () => {
  const ok = lerBarbeiro({ nome: "  Carlos  ", especialidade: "Degradê", comissao: "45", dias: [6, 1, 2, 3, 4, 5, 5], inicio: "09:00", fim: "19:00", almocoInicio: "12:00", almocoFim: "13:00" });
  assert.ok(ok.ok);
  if (ok.ok) assert.deepEqual(ok.valor, CARLOS);
  assert.equal(lerBarbeiro({ ...CARLOS, inicio: "09:00", fim: "19:00", dias: [] }).ok, false);
  assert.equal(lerBarbeiro({ nome: "A", dias: [1], inicio: "19:00", fim: "09:00" }).ok, false);
  assert.equal(lerBarbeiro({ nome: "A", dias: [1], inicio: "09:00", fim: "19:00", almocoInicio: "08:00", almocoFim: "09:00" }).ok, false);
  assert.equal(lerBarbeiro({ nome: "A", dias: [1], inicio: "09:00", fim: "19:00", almocoInicio: "12:00" }).ok, false);
  const dono = lerBarbeiro({ nome: "Zé", dono: true, comissao: "50", dias: [1], inicio: "09:00", fim: "18:00" });
  assert.ok(dono.ok && dono.valor.comissao === 0 && dono.valor.almocoInicio === null);
  // O que vai para o banco volta igual.
  assert.deepEqual(barbeiroGuardado("Carlos", dadosDoBarbeiro(CARLOS)), CARLOS);
});

test("as datas: no relógio de Brasília", () => {
  assert.equal(dataValida("2026-02-29"), false);
  assert.equal(dataValida("2028-02-29"), true);
  assert.equal(diaDaSemana("2026-12-14"), 1);
  assert.equal(somarDias("2026-12-31", 1), "2027-01-01");
  assert.deepEqual(agoraEmBrasilia(new Date("2026-12-14T02:30:00Z")), { data: "2026-12-13", minutos: 23 * 60 + 30 });
  assert.equal(instante("2026-12-14", 600).toISOString(), "2026-12-14T13:00:00.000Z");
  assert.equal(diaCurto("2026-12-14"), "seg 14/12");
});

test("a grade: pula o almoço, marca o ocupado e respeita o fim do turno", () => {
  const { trabalha, horarios } = horariosDoDia({
    barbeiro: CARLOS, data: "2026-12-14", duracao: 45, ocupados: [{ inicio: 840, fim: 885 }],
    agora: { data: "2026-12-10", minutos: 600 }, passo: 30,
  });
  assert.equal(trabalha, true);
  const h = (hhmm: string) => horarios.find((x) => x.inicio === minutosDe(hhmm));
  assert.equal(horarios[0]!.inicio, 540);
  assert.equal(h("11:00")?.livre, true);
  assert.equal(h("11:30"), undefined); // 11:30–12:15 encosta no almoço
  assert.equal(h("12:30"), undefined);
  assert.equal(h("13:00")?.livre, true);
  assert.equal(h("13:30")?.livre, false); // 13:30–14:15 cruza o das 14:00
  assert.equal(h("14:30")?.livre, false);
  assert.equal(h("15:00")?.livre, true);
  assert.equal(h("18:00")?.livre, true);
  assert.equal(horarios.at(-1)!.inicio, minutosDe("18:15")); // melhorias-105: o encaixe encosta no fim do turno (18:30 + 45 passaria)
  assert.equal(horarios.at(-1)!.encaixe, true);
  // Domingo ele não trabalha; dia que já passou não tem horário.
  assert.equal(horariosDoDia({ barbeiro: CARLOS, data: "2026-12-13", duracao: 45, ocupados: [], agora: { data: "2026-12-10", minutos: 0 } }).trabalha, false);
  assert.equal(horariosDoDia({ barbeiro: CARLOS, data: "2026-12-09", duracao: 45, ocupados: [], agora: { data: "2026-12-10", minutos: 0 } }).horarios.length, 0);
  // Hoje: só daqui a 15 minutos (10:20 → a partir das 11:00 na grade de 30).
  const hoje = horariosDoDia({ barbeiro: CARLOS, data: "2026-12-14", duracao: 45, ocupados: [], agora: { data: "2026-12-14", minutos: 620 }, passo: 30 });
  assert.equal(hoje.horarios[0]!.inicio, 660);
  // A grade de 20 minutos.
  const vinte = horariosDoDia({ barbeiro: CARLOS, data: "2026-12-14", duracao: 30, ocupados: [], agora: { data: "2026-12-10", minutos: 0 }, passo: 20 });
  assert.deepEqual(vinte.horarios.slice(0, 3).map((x) => horaDe(x.inicio)), ["09:00", "09:20", "09:40"]);
});

test("o dinheiro do horário: o preço cobrado (ou o sugerido) e o repasse do barbeiro", () => {
  const degrade = KIT.find((s) => s.nome.toLowerCase().includes("degrad"))!;
  assert.equal(precoDoHorario({ ...degrade, precoCobrado: 5000 }, 4188), 5000);
  assert.equal(precoDoHorario({ ...degrade, precoCobrado: null }, 4188), 4188);
  assert.equal(precoDoHorario({ ...degrade, precoCobrado: null }, null), 0);
  assert.equal(repasseDoHorario(PERFIL_PADRAO, CARLOS, degrade, 5000), 2250);
  const liquido = { ...PERFIL_PADRAO, baseComissao: "liquido" as const };
  // 50,00 − 2,5% da maquininha − os produtos; 45% disso.
  const base = 5000 * (1 - 0.025) - degrade.produtos;
  assert.equal(repasseDoHorario(liquido, CARLOS, degrade, 5000), Math.round(0.45 * base));
  assert.equal(repasseDoHorario(PERFIL_PADRAO, { ...CARLOS, dono: true }, degrade, 5000), 0);
});

test("as mensagens do WhatsApp", () => {
  const m = msgServicos("", [{ n: 1, nome: "Degradê", preco: 5000, minutos: 45 }]);
  assert.match(m, /Qual serviço você quer\?/);
  assert.match(m, /1\) Degradê — R\$\s?50,00 \(45 min\)/);
  assert.match(msgHorarios("Carlos", "2026-12-14", [{ n: 1, inicio: 870 }]), /seg 14\/12[\s\S]*1\) 14:30/);
  assert.equal(msgConfirmado("Degradê", "Carlos", "2026-12-14", 870), "Prontinho! ✅ Degradê com Carlos na seg 14/12 às 14:30. Até lá!");
});

test("o horário cancelado na Agenda do JOE libera a cadeira", () => {
  assert.equal(statusEfetivo("agendado", 7, "agendada"), "agendado");
  assert.equal(statusEfetivo("agendado", 7, "cancelada"), "cancelado");
  assert.equal(statusEfetivo("agendado", 7, null), "cancelado"); // o compromisso foi apagado da Agenda
  assert.equal(statusEfetivo("concluido", 7, null), "concluido");
  assert.equal(statusEfetivo("agendado", null, null), "agendado");
});
