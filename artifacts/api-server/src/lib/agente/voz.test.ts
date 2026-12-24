import { test } from "node:test";
import assert from "node:assert/strict";
import { TELAS_DO_JOE, falaDoTexto, instrucoesDeVoz, dialogoDaAnalise, notaDaAnalise } from "./voz.ts";

test("a fala: sem markdown, sem lista, sem link — frases para ouvir", () => {
  assert.equal(falaDoTexto("**Três negócios** parados:\n- Acme (12 dias)\n- Beta (9 dias)"), "Três negócios parados: Acme (12 dias). Beta (9 dias)");
  assert.equal(falaDoTexto("## Resumo\nTudo certo, Chefe."), "Resumo. Tudo certo, Chefe.");
  assert.equal(falaDoTexto("Veja [o relatório](https://x.com/r) ou https://joeapp.com.br/a"), "Veja o relatório ou o link");
  assert.equal(falaDoTexto("1. Ligar para a Acme\n2. Mandar a proposta"), "Ligar para a Acme. Mandar a proposta");
  assert.equal(falaDoTexto("Olá!\nTudo bem."), "Olá! Tudo bem.");
  assert.equal(falaDoTexto(null), "");
});

test("a fala longa corta no fim de uma frase (o texto inteiro fica na tela)", () => {
  const longo = "Primeira frase curta. " + "Segunda frase com bastante coisa para dizer. ".repeat(12) + "Fim.";
  const f = falaDoTexto(longo, 120);
  assert.ok(f.length <= 120, f);
  assert.ok(/[.!?]$/.test(f), f);
  assert.ok(f.startsWith("Primeira frase curta."));
  const semPonto = falaDoTexto("palavra ".repeat(80), 60);
  assert.ok(semPonto.length <= 61 && semPonto.endsWith("…"), semPonto);
});

test("o modo voz: curto, sem lista, o tratamento sem adivinhar e a tela pela ferramenta", () => {
  const p = instrucoesDeVoz();
  for (const t of ["MODO VOZ", "uma a três frases", "Nada de listas", "\"Chefe\"", "nunca adivinhe", "abrir_tela", "Nunca diga\nque abriu sem ter chamado a ferramenta", "aprovação na tela"]) {
    assert.ok(p.includes(t), `faltou: ${t}`);
  }
});

test("as telas que o JOE abre são abas do app (o Kanban é o funil de vendas; o funil é a automação)", () => {
  for (const aba of ["dashboard", "kanban", "agenda", "propostas", "whatsapp", "funil", "financeiro"]) assert.ok(aba in TELAS_DO_JOE, aba);
  assert.match(TELAS_DO_JOE.kanban, /funil de vendas/);
  assert.match(TELAS_DO_JOE.funil, /não é o Kanban/);
  assert.ok(!("b2bai" in TELAS_DO_JOE) && !("users" in TELAS_DO_JOE));
});

test("a análise de um card: o JOE sabe abrir a ficha e perguntar uma coisa por vez; o diálogo vira nota", () => {
  const p = instrucoesDeVoz();
  assert.match(p, /ANÁLISE DE UM NEGÓCIO/);
  assert.match(p, /UMA pergunta por vez/);
  assert.match(p, /Fechar e concluir/);
  const d = dialogoDaAnalise([
    { joe: "  Quem decide a compra?  ", voce: "A diretora,\n a Ana." },
    { joe: "Qual o próximo passo?", voce: "" },          // sem resposta: fica de fora
    "lixo", null,
    ...Array.from({ length: 20 }, (_, i) => ({ joe: `P${i}?`, voce: `R${i}` })),
  ]);
  assert.equal(d.length, 12);
  assert.deepEqual(d[0], { joe: "Quem decide a compra?", voce: "A diretora, a Ana." });
  assert.equal(notaDaAnalise(d.slice(0, 2)), "JOE: Quem decide a compra?\nResposta: A diretora, a Ana.\n\nJOE: P0?\nResposta: R0");
  assert.deepEqual(dialogoDaAnalise("nada"), []);
});
