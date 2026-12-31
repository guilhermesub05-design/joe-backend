import { test } from "node:test";
import assert from "node:assert/strict";
import { consumoFechado, consumoPorProvedor } from "./ia-provedores-regras.ts";

const L = (provedor: string, origem: string, tokens: number) => ({ provedor, modelo: "m", origem, chamadas: 1, falhas: 0, entrada: tokens, saida: 0 });
const soma = (ls: { origem: string; conversas: number }[], o: string) => ls.filter((l) => (o === "plataforma" ? l.origem === "plataforma" : l.origem !== "plataforma")).reduce((s, l) => s + l.conversas, 0);

test("fecha com a carteira: as conversas da IA do JOE somam ceil(consumido/4000), sem o arredondamento linha a linha", () => {
  // 3 provedores com 1.000 tokens cada: linha a linha dariam 3 conversas; o total de 3.000 tokens é 1 conversa.
  const r = consumoFechado(consumoPorProvedor([L("gemini", "plataforma", 1000), L("anthropic", "plataforma", 1000), L("openai", "plataforma", 1000)]), 3000);
  assert.equal(soma(r, "plataforma"), 1);
  assert.ok(!r.some((l) => l.sem_detalhe));
});

test("a linha sem detalhe (antes de 29/12) não muda de valor quando a IA do JOE responde de novo", () => {
  const antes = consumoFechado(consumoPorProvedor([L("gemini", "plataforma", 8000)]), 8000 + 12000);
  const sd1 = antes.find((l) => l.sem_detalhe)!;
  assert.equal(sd1.conversas, 3); assert.equal(soma(antes, "plataforma"), 5);
  // Mais uma resposta (4.000 tokens) entra no registro E na carteira: a linha sem detalhe fica igual.
  const depois = consumoFechado(consumoPorProvedor([L("gemini", "plataforma", 12000)]), 12000 + 12000);
  assert.equal(depois.find((l) => l.sem_detalhe)!.conversas, 3); assert.equal(soma(depois, "plataforma"), 6);
});

test("a conta da empresa fecha consigo mesma e nunca entra na conta da IA do JOE", () => {
  const r = consumoFechado(consumoPorProvedor([L("gemini", "empresa", 6000), L("gemini", "plataforma", 4000)]), 4000);
  assert.equal(soma(r, "empresa"), 2); assert.equal(soma(r, "plataforma"), 1);
  assert.equal(consumoFechado(consumoPorProvedor([]), 0).length, 0);
});
