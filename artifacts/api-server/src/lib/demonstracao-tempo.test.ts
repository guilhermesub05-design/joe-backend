import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  inicioDoMesBR, diaDoMesBR, diaBR, horaBR, emBR, noMes, receitaNoRitmo, repartir, datasRecorrentes, mesAntes, diaDoMes,
} from "./demonstracao-tempo.ts";

describe("o relógio da demonstração", () => {
  it("o mês começa à meia-noite de Brasília (03:00 UTC)", () => {
    assert.equal(inicioDoMesBR(new Date("2026-11-06T15:00:00Z")).toISOString(), "2026-11-01T03:00:00.000Z");
    // 01:30 UTC do dia 1 ainda é o mês anterior em Brasília
    assert.equal(inicioDoMesBR(new Date("2026-12-01T01:30:00Z")).toISOString(), "2026-11-01T03:00:00.000Z");
  });
  it("o dia do mês e o tamanho do mês, em Brasília", () => {
    assert.deepEqual(diaDoMesBR(new Date("2026-11-06T15:00:00Z")), { dia: 6, diasNoMes: 30 });
    assert.deepEqual(diaDoMesBR(new Date("2027-02-01T02:00:00Z")), { dia: 31, diasNoMes: 31 });
  });
  it("dia e hora de Brasília", () => {
    const d = new Date("2026-11-06T02:10:00Z");
    assert.equal(diaBR(d), "2026-11-05");
    assert.equal(horaBR(d), "23:10");
    assert.equal(emBR(new Date("2026-11-06T15:00:00Z"), 1, 10).toISOString(), "2026-11-07T13:00:00.000Z");
  });
  it("noMes fica sempre dentro do mês e nunca no futuro — inclusive minutos depois da virada", () => {
    for (const agora of [new Date("2026-11-01T03:05:00Z"), new Date("2026-11-01T09:00:00Z"), new Date("2026-11-06T15:00:00Z"), new Date("2026-11-30T23:59:00Z")]) {
      const ini = inicioDoMesBR(agora).getTime();
      for (const f of [0, 0.2, 0.5, 0.9, 1]) {
        const t = noMes(agora, f).getTime();
        assert.ok(t >= ini && t <= agora.getTime(), `${agora.toISOString()} f=${f}`);
      }
      assert.ok(noMes(agora, 0.2) <= noMes(agora, 0.8));
    }
  });
  it("a receita no ritmo acompanha o dia do mês", () => {
    assert.equal(receitaNoRitmo(new Date("2026-11-06T15:00:00Z"), 120000), 25440);
    assert.equal(receitaNoRitmo(new Date("2026-11-01T12:00:00Z"), 120000), 4240);
    assert.ok(receitaNoRitmo(new Date("2026-11-30T12:00:00Z"), 120000) > 120000);
  });
  it("repartir em reais redondos, com piso", () => {
    assert.deepEqual(repartir(25440, [45, 30, 25], 3000), [11400, 7600, 6400]);
    assert.deepEqual(repartir(4240, [45, 30, 25], 3000), [3000, 3000, 3000]);
  });
  it("o gasto recorrente sempre inclui hoje", () => {
    const agora = new Date("2026-11-01T04:00:00Z");
    const d = datasRecorrentes(agora, 3, 9);
    assert.deepEqual(d, ["2026-11-01", "2026-10-29", "2026-10-26", "2026-10-23"]);
  });
  it("meses para trás e o dia limitado ao fim do mês", () => {
    assert.equal(mesAntes(new Date("2026-11-06T15:00:00Z"), 0), "2026-11");
    assert.equal(mesAntes(new Date("2026-11-06T15:00:00Z"), 5), "2026-06");
    assert.equal(mesAntes(new Date("2027-01-10T15:00:00Z"), 1), "2026-12");
    assert.equal(diaDoMes("2026-02", 30), "2026-02-28");
    assert.equal(diaDoMes("2026-11", 5), "2026-11-05");
  });
});
