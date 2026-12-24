// melhorias-105 — Barbearia Pro, pacote 2: Agenda sem faltas (o encaixe sem buracos, a falta e o sinal pelo Pix).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  horariosDoDia, horaDe, minutosDe, statusEfetivo, chaveDoTelefone, lerRegraDoSinal, regraDoSinalGuardada, exigeSinal, valorDoSinal,
  prazoDoSinal, ateQuando, instante, msgSinal, msgSinalPago, REGRA_DO_SINAL_PADRAO, type Barbeiro,
} from "./barbearia-agenda-regras.ts";

const RAFA: Barbeiro = {
  nome: "Rafa", especialidade: "Barba", dono: false, comissao: 4000, dias: [1, 2, 3, 4, 5, 6],
  inicio: 540, fim: 1140, almocoInicio: 720, almocoFim: 780,
};
const lista = (hs: { inicio: number; livre: boolean; encaixe?: boolean }[]) => hs.map((h) => `${horaDe(h.inicio)}${h.livre ? "" : "x"}${h.encaixe ? "*" : ""}`).join(" ");

test("o encaixe: cola no fim do anterior e no começo do próximo, e esconde o buraco que ninguém compra", () => {
  // Um corte de 35 min das 10:00 às 10:35; o menor serviço da casa tem 30 min; a grade é de 30.
  const g = horariosDoDia({
    barbeiro: RAFA, data: "2026-12-14", duracao: 35, ocupados: [{ inicio: 600, fim: 635 }],
    agora: { data: "2026-12-10", minutos: 0 }, passo: 30, menorServico: 30,
  });
  assert.equal(lista(g.horarios.filter((h) => h.inicio < 780)),
    // 09:00–10:00 (60 min) não tem opção limpa: ficam os dois encaixes; 10:35 cola no corte; 11:00 deixaria 25 min
    // antes (buraco) e some; 11:25 cola no almoço. Os da grade que cruzam o corte aparecem ocupados.
    "09:00 09:25* 09:30x 10:00x 10:30x 10:35* 11:25*");
  const tarde = g.horarios.filter((h) => h.inicio >= 780);
  assert.equal(tarde[0]!.inicio, 780);
  assert.equal(tarde.find((h) => h.inicio === minutosDe("18:00")), undefined, "18:00–18:35 deixaria 25 min antes de fechar");
  assert.equal(lista(tarde.slice(-2)), "17:30 18:25*");
  // Sem o menor serviço (0), nada some: só entram os encaixes.
  const solto = horariosDoDia({ barbeiro: RAFA, data: "2026-12-14", duracao: 35, ocupados: [{ inicio: 600, fim: 635 }], agora: { data: "2026-12-10", minutos: 0 }, passo: 30 });
  assert.ok(solto.horarios.some((h) => h.inicio === minutosDe("11:00") && h.livre));
  assert.ok(solto.horarios.some((h) => h.inicio === minutosDe("10:35") && h.encaixe));
});

test("o encaixe hoje: o que já passou não é buraco e nada começa antes de 15 minutos", () => {
  const g = horariosDoDia({
    barbeiro: RAFA, data: "2026-12-14", duracao: 35, ocupados: [{ inicio: 600, fim: 635 }],
    agora: { data: "2026-12-14", minutos: 650 }, passo: 30, menorServico: 30,
  });
  // 10:50 + 15 = 11:05: 11:00 não pode; o primeiro livre é 11:25 (colado no almoço).
  assert.equal(lista(g.horarios.filter((h) => h.inicio < 780)), "11:25*");
});

test("a falta: o horário que faltou fica como falta, mesmo com o compromisso cancelado", () => {
  assert.equal(statusEfetivo("faltou", 7, "cancelada"), "faltou");
  assert.equal(statusEfetivo("faltou", null, null), "faltou");
});

test("o cliente pelo telefone: o DDD e os 8 últimos números", () => {
  assert.equal(chaveDoTelefone("(31) 99876-5432"), "3198765432");
  assert.equal(chaveDoTelefone("5531998765432"), "3198765432");
  assert.equal(chaveDoTelefone("553198765432"), "3198765432"); // o WhatsApp sem o 9
  assert.equal(chaveDoTelefone("+55 31 3333-4444"), "3133334444");
  assert.equal(chaveDoTelefone("98765432"), null);
  assert.equal(chaveDoTelefone(null), null);
});

test("a regra do sinal: o que se digita, o guardado e quando ela pede", () => {
  const ok = lerRegraDoSinal({ ligado: true, faltas: "2", percentual: "30", dias: [6, 5, 5, 9], prazoMin: 60 });
  assert.ok(ok.ok);
  if (ok.ok) assert.deepEqual(ok.valor, { ligado: true, faltas: 2, percentual: 3000, dias: [5, 6], prazoMin: 60 });
  const erro = (v: unknown) => { const r = lerRegraDoSinal(v); return r.ok ? "" : r.erro; };
  assert.match(erro({ ligado: true, faltas: 0, percentual: "30", dias: [5], prazoMin: 60 }), /de 1 a 10/);
  assert.match(erro({ ligado: true, faltas: 2, percentual: "2", dias: [5], prazoMin: 60 }), /5% a 100%/);
  assert.match(erro({ ligado: true, faltas: 2, percentual: "30", dias: [], prazoMin: 60 }), /dias/);
  assert.match(erro({ ligado: false, faltas: 2, percentual: "30", dias: [5], prazoMin: 45 }), /prazo/);
  assert.deepEqual(regraDoSinalGuardada(null), REGRA_DO_SINAL_PADRAO);
  assert.equal(regraDoSinalGuardada({ ligado: true, dias: [] }).ligado, false);
  const regra = { ...REGRA_DO_SINAL_PADRAO, ligado: true };
  assert.equal(exigeSinal(regra, 2, "2026-12-18"), true); // sexta
  assert.equal(exigeSinal(regra, 1, "2026-12-18"), false); // uma falta só
  assert.equal(exigeSinal(regra, 3, "2026-12-16"), false); // quarta
  assert.equal(exigeSinal(REGRA_DO_SINAL_PADRAO, 5, "2026-12-19"), false); // desligada
});

test("o valor e o prazo do sinal", () => {
  assert.equal(valorDoSinal(4000, 3000), 1200);
  assert.equal(valorDoSinal(3999, 3000), 1200);
  const agora = new Date("2026-12-18T13:00:00-03:00");
  assert.equal(prazoDoSinal(agora, instante("2026-12-19", 600), 60).toISOString(), new Date("2026-12-18T14:00:00-03:00").toISOString());
  // O prazo nunca passa do começo do horário.
  assert.equal(prazoDoSinal(agora, instante("2026-12-18", 800), 60).toISOString(), instante("2026-12-18", 800).toISOString());
  assert.equal(ateQuando(new Date("2026-12-18T14:00:00-03:00"), "2026-12-18"), "até as 14:00");
  assert.equal(ateQuando(new Date("2026-12-19T00:30:00-03:00"), "2026-12-18"), "até sáb 19/12 às 00:30");
});

test("as mensagens do sinal pelo WhatsApp", () => {
  const m = msgSinal("Corte social", "Rafa", "2026-12-19", 600, 1200, "até as 14:00");
  assert.match(m, /Corte social com Rafa na sáb 19\/12 às 10:00/);
  assert.match(m, /sinal de R\$\s?12,00 pelo Pix/);
  assert.match(m, /Pague até as 14:00/);
  assert.match(msgSinalPago("Corte social", "Rafa", "2026-12-19", 600), /Sinal recebido ✅/);
});
