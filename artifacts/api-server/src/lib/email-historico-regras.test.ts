import { test } from "node:test";
import assert from "node:assert/strict";
import { enderecosDoEnvio, negociosDoEnvio, registroDoEnvio, trechoDoTexto, TITULO_MAX } from "./email-historico-regras.ts";

test("os endereços do envio: Para, Cc e Cco, sem repetir, em minúsculas e com limite (melhorias-59)", () => {
  assert.deepEqual(enderecosDoEnvio([["Ana <Ana@Cliente.com>", "vendas@cliente.com"], ["ana@cliente.com", "Beto <beto@cliente.com>"], undefined, ["lixo", ""]]),
    ["ana@cliente.com", "vendas@cliente.com", "beto@cliente.com"]);
  assert.equal(enderecosDoEnvio([Array.from({ length: 30 }, (_, i) => `c${i}@x.com`)]).length, 20);
});

test("o começo do texto: sem a citação do Responder nem a mensagem encaminhada, numa linha (melhorias-59)", () => {
  assert.equal(trechoDoTexto("Oi Ana,\n\nsegue o orçamento.\n\nEm 01/11/2026, 09:00, Ana Cliente <ana@cliente.com> escreveu:\n> Segue a proposta."), "Oi Ana, segue o orçamento.");
  assert.equal(trechoDoTexto("Veja abaixo.\n\n---------- Mensagem encaminhada ----------\nDe: x"), "Veja abaixo.");
  assert.equal(trechoDoTexto("> só citação"), "");
  const longo = trechoDoTexto("a ".repeat(400));
  assert.ok(longo.length === 240 && longo.endsWith("…"));
});

test("o registro do envio: o título com o assunto e a linha com quem recebeu, os anexos e o trecho (melhorias-59)", () => {
  assert.deepEqual(registroDoEnvio({ assunto: "Re: Proposta  comercial", para: ["ana@cliente.com"], cc: ["beto@cliente.com"], cco: ["chefe@empresa.com"], texto: "Oi Ana, segue.\n\n> antigo", anexos: 1 }),
    { titulo: "E-mail enviado: Re: Proposta comercial", descricao: "Para: ana@cliente.com · Cc: beto@cliente.com · Cco: chefe@empresa.com · 1 anexo · “Oi Ana, segue.”" });
  const muitos = registroDoEnvio({ assunto: "", para: ["a@x.com", "b@x.com", "c@x.com", "d@x.com", "e@x.com"], cc: [], cco: [], texto: "", anexos: 2 });
  assert.deepEqual(muitos, { titulo: "E-mail enviado: (sem assunto)", descricao: "Para: a@x.com, b@x.com, c@x.com e mais 2 · 2 anexos" });
  assert.equal(registroDoEnvio({ assunto: "x".repeat(400), para: [], cc: [], cco: [], texto: "", anexos: 0 }).titulo.length, TITULO_MAX);
  assert.equal(registroDoEnvio({ assunto: "Oi", para: [], cc: [], cco: [], texto: "", anexos: 0 }).descricao, null);
});

test("de quais negócios: um por endereço, o aberto e o mais recente, também pelo cliente vinculado, sem repetir (melhorias-59)", () => {
  const negocios = [
    { id: 1, email: " Ana@Cliente.com ", contactId: null, aberto: true, atualizado: "2026-11-01T00:00:00Z" },
    { id: 2, email: "ana@cliente.com", contactId: null, aberto: false, atualizado: "2026-11-09T00:00:00Z" },
    { id: 3, email: "ana@cliente.com", contactId: null, aberto: true, atualizado: "2026-11-05T00:00:00Z" },
    { id: 4, email: null, contactId: 7, aberto: true, atualizado: "2026-11-02T00:00:00Z" },
    { id: 5, email: "vendas@cliente.com", contactId: null, aberto: true, atualizado: "2026-11-02T00:00:00Z" },
  ];
  const contatos = [{ id: 7, email: "Beto@cliente.com" }];
  assert.deepEqual(negociosDoEnvio(["ana@cliente.com", "beto@cliente.com", "ze@gmail.com"], negocios, contatos), [3, 4]);
  assert.deepEqual(negociosDoEnvio(["ana@cliente.com", "ana@cliente.com"], negocios.filter((n) => n.id === 2), []), [2]);
  assert.deepEqual(negociosDoEnvio(["ze@gmail.com"], negocios, contatos), []);
});
