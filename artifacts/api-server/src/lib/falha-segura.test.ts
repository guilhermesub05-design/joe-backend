import { test } from "node:test";
import assert from "node:assert/strict";
import { criarRegistroDeFalha } from "./falha-segura.ts";

test("com o logger funcionando, registra e alerta uma vez cada", () => {
  const log: string[] = [], alertas: string[] = [], reserva: string[] = [];
  const registrar = criarRegistroDeFalha({
    log: (m) => log.push(m), alertar: (t) => alertas.push(t), reserva: (m) => reserva.push(m),
  });
  registrar("[uncaughtException] x", "Exceção não tratada", new Error("x"));
  assert.deepEqual(log, ["[uncaughtException] x"]);
  assert.deepEqual(alertas, ["Exceção não tratada"]);
  assert.deepEqual(reserva, []);
});

test("logger quebrado: não lança e usa a reserva", () => {
  const reserva: string[] = [];
  const registrar = criarRegistroDeFalha({
    log: () => { throw new Error("the worker has exited"); },
    alertar: () => {},
    reserva: (m) => reserva.push(m),
  });
  assert.doesNotThrow(() => registrar("[uncaughtException] x", "Exceção", new Error("x")));
  assert.deepEqual(reserva, ["[uncaughtException] x"]);
});

test("logger e reserva quebrados: desiste em silêncio, sem lançar", () => {
  const registrar = criarRegistroDeFalha({
    log: () => { throw new Error("log"); },
    alertar: () => { throw new Error("alerta"); },
    reserva: () => { throw new Error("reserva"); },
  });
  assert.doesNotThrow(() => registrar("m", "t", new Error("x")));
});

test("alerta quebrado não impede o log nem lança", () => {
  const log: string[] = [];
  const registrar = criarRegistroDeFalha({
    log: (m) => log.push(m), alertar: () => { throw new Error("whatsapp fora"); },
  });
  assert.doesNotThrow(() => registrar("m", "t", null));
  assert.deepEqual(log, ["m"]);
});

test("falha durante o registro de outra falha não entra em laço", () => {
  let chamadas = 0;
  let registrar: (m: string, t: string, e: unknown) => void = () => {};
  registrar = criarRegistroDeFalha({
    log: (m) => {
      chamadas++;
      // O que travou o servidor: o registro dispara o handler de novo.
      registrar(`${m} (de novo)`, "t", new Error("eco"));
    },
    alertar: () => {},
  });
  registrar("primeira", "t", new Error("x"));
  assert.equal(chamadas, 1);
  // E depois do laço evitado, a próxima falha volta a ser registrada.
  registrar("segunda", "t", new Error("y"));
  assert.equal(chamadas, 2);
});
