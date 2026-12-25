import { test } from "node:test";
import assert from "node:assert/strict";
import { assuntoDoPasso, horaDoPasso, lerSequencia, planoDaSequencia } from "./sequencia-regras.ts";

const MODELOS = new Set([10, 11, 12]);

test("a sequência da tela: nome, de 1 a 6 passos, dias crescentes e modelos da empresa (melhorias-66)", () => {
  assert.deepEqual(lerSequencia({ nome: "  Prospecção   fria ", passos: [{ dia: "0", modelo_id: 10 }, { dia: 3, modelo_id: "11" }, { dia: 7, modelo_id: 12 }] }, MODELOS),
    { nome: "Prospecção fria", passos: [{ dia: 0, modelo_id: 10 }, { dia: 3, modelo_id: 11 }, { dia: 7, modelo_id: 12 }] });
  const erro = (b: Record<string, unknown>) => (lerSequencia(b, MODELOS) as { erro: string }).erro;
  assert.match(erro({ nome: " ", passos: [{ dia: 0, modelo_id: 10 }] }), /Dê um nome/);
  assert.match(erro({ nome: "x".repeat(81), passos: [{ dia: 0, modelo_id: 10 }] }), /até 80/);
  assert.match(erro({ nome: "A", passos: [] }), /pelo menos um passo/);
  assert.match(erro({ nome: "A", passos: Array.from({ length: 7 }, (_, i) => ({ dia: i, modelo_id: 10 })) }), /até 6 passos/);
  assert.match(erro({ nome: "A", passos: [{ dia: 61, modelo_id: 10 }] }), /de 0 a 60/);
  assert.match(erro({ nome: "A", passos: [{ dia: 0, modelo_id: 99 }] }), /modelo do passo 1/);
  assert.match(erro({ nome: "A", passos: [{ dia: 3, modelo_id: 10 }, { dia: 3, modelo_id: 11 }] }), /passo 2 tem de ser depois do passo 1/);
});

test("a hora de cada passo: o dia 0 na hora; os outros às 9h de Brasília, sem sábado nem domingo (melhorias-66)", () => {
  const inicio = new Date("2026-11-13T18:30:00Z");   // sexta, 15h30 em Brasília
  assert.equal(horaDoPasso(inicio, 0, inicio).toISOString(), "2026-11-13T18:30:00.000Z");
  assert.equal(horaDoPasso(inicio, 3, inicio).toISOString(), "2026-11-16T12:00:00.000Z");   // segunda, 9h
  assert.equal(horaDoPasso(inicio, 1, inicio).toISOString(), "2026-11-16T12:00:00.000Z");   // sábado → segunda
  assert.equal(horaDoPasso(inicio, 2, inicio).toISOString(), "2026-11-16T12:00:00.000Z");   // domingo → segunda
  assert.equal(horaDoPasso(inicio, 7, inicio).toISOString(), "2026-11-20T12:00:00.000Z");   // sexta seguinte
  // Já passou da hora (o servidor esteve fora): sai agora, sem voltar no tempo.
  const tarde = new Date("2026-11-20T15:00:00Z");
  assert.equal(horaDoPasso(inicio, 7, tarde).toISOString(), tarde.toISOString());
  assert.deepEqual(planoDaSequencia([{ dia: 0, modelo_id: 1 }, { dia: 3, modelo_id: 2 }], inicio).map((d) => d.toISOString()), ["2026-11-13T18:30:00.000Z", "2026-11-16T12:00:00.000Z"]);
});

test("o assunto do passo: o do modelo, ou a resposta na mesma conversa (melhorias-66)", () => {
  assert.deepEqual(assuntoDoPasso("Proposta da JOE", "Oi"), { assunto: "Proposta da JOE", naConversa: false });
  assert.deepEqual(assuntoDoPasso("  ", "Proposta da JOE"), { assunto: "Re: Proposta da JOE", naConversa: true });
  assert.deepEqual(assuntoDoPasso("", "RE: Proposta"), { assunto: "RE: Proposta", naConversa: true });
  assert.deepEqual(assuntoDoPasso("", null), { assunto: "(sem assunto)", naConversa: false });
});
