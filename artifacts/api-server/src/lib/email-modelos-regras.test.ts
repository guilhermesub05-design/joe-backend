import { test } from "node:test";
import assert from "node:assert/strict";
import { depoisDaFalha, lerAgendamento, lerModelo, preencherModelo, valoresDosCampos, NOME_MAX } from "./email-modelos-regras.ts";

test("o modelo da tela: nome obrigatório e curto, assunto ou texto (melhorias-62)", () => {
  assert.deepEqual(lerModelo({ nome: "  Retorno   da proposta ", assunto: " Sobre a  proposta ", corpo: "Olá {nome},\r\nsegue.\n\n" }),
    { nome: "Retorno da proposta", assunto: "Sobre a proposta", corpo: "Olá {nome},\nsegue." });
  assert.deepEqual(lerModelo({ nome: "", assunto: "x" }), { erro: "Dê um nome ao modelo." });
  assert.deepEqual(lerModelo({ nome: "x".repeat(NOME_MAX + 1), assunto: "x" }), { erro: `O nome do modelo vai até ${NOME_MAX} letras.` });
  assert.deepEqual(lerModelo({ nome: "Vazio", assunto: " ", corpo: "  \n " }), { erro: "O modelo está vazio: escreva o assunto ou o texto." });
});

test("os campos do modelo: trocados com o CRM; o que falta continua escrito; o que não é campo fica igual (melhorias-62)", () => {
  const v = valoresDosCampos({ contato: "Ana Cliente", empresa: "Cliente SA", proposta: "Obra da sede", valor: "12000.00", vendedor: "Rita Mail", minhaEmpresa: "Empresa Mail" });
  assert.deepEqual(v, { nome: "Ana", empresa: "Cliente SA", proposta: "Obra da sede", valor: "R$ 12.000,00", vendedor: "Rita", minha_empresa: "Empresa Mail" });
  assert.deepEqual(preencherModelo("Olá { Nome }, a {proposta} da {EMPRESA} fica em {valor}. {vendedor} — {minha_empresa} {cupom}", v),
    { texto: "Olá Ana, a Obra da sede da Cliente SA fica em R$ 12.000,00. Rita — Empresa Mail {cupom}", faltando: [] });
  const sem = preencherModelo("Olá {nome}, sobre a {proposta}: {proposta}", valoresDosCampos({ contato: "", proposta: null }));
  assert.deepEqual(sem, { texto: "Olá {nome}, sobre a {proposta}: {proposta}", faltando: ["nome", "proposta"] });
  assert.equal(valoresDosCampos({ valor: 0 }).valor, "");
});

test("a hora do envio agendado: de 1 minuto a 1 ano à frente; e a nova tentativa depois de falhar (melhorias-62)", () => {
  const agora = new Date("2026-11-13T12:00:00Z");
  assert.deepEqual(lerAgendamento("2026-11-14T11:00:00Z", agora), { enviarEm: new Date("2026-11-14T11:00:00Z") });
  assert.deepEqual(lerAgendamento("2026-11-13T12:00:30Z", agora), { erro: "Escolha um horário daqui a pelo menos 1 minuto." });
  assert.deepEqual(lerAgendamento("2028-01-01T00:00:00Z", agora), { erro: "O envio pode ser agendado para até 1 ano à frente." });
  assert.deepEqual(lerAgendamento("amanhã", agora), { erro: "Escolha o dia e a hora do envio." });
  assert.deepEqual(lerAgendamento(undefined, agora), { erro: "Escolha o dia e a hora do envio." });
  assert.deepEqual(depoisDaFalha(1, agora), { status: "agendado", enviarEm: new Date("2026-11-13T12:05:00Z") });
  assert.deepEqual(depoisDaFalha(3, agora), { status: "falhou" });
});
