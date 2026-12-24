import { test } from "node:test";
import assert from "node:assert/strict";
import { ESTRUTURA_DA_DEMONSTRACAO, SERVICOS_DA_DEMONSTRACAO } from "./demonstracao-servicos.ts";
import { configGuardada, precificarServico, servicoGuardado, type Contexto } from "./servicos-regras.ts";

test("a demonstração traz três serviços prontos: um na margem, um abaixo e um no prejuízo", () => {
  const ctx: Contexto = { regime: null, taxas: null, forma: "pix" };
  // Como o banco devolve (o que a rota lê): a estrutura e cada serviço passam pela leitura do que foi guardado.
  const c = configGuardada(JSON.parse(JSON.stringify(ESTRUTURA_DA_DEMONSTRACAO)));
  const ids = new Set(c.equipe.map((p) => p.id));
  const estados = SERVICOS_DA_DEMONSTRACAO.map(({ nome, ...dados }) => {
    const s = servicoGuardado(nome, JSON.parse(JSON.stringify(dados)));
    assert.ok(s.equipe.every((e) => ids.has(e.profissional)), `${nome}: equipe fora da estrutura`);
    return precificarServico(s, c, ctx);
  });
  assert.deepEqual(estados.map((e) => e.status), ["ok", "abaixo", "prejuizo"]);
  for (const e of estados) assert.ok(e.preco !== null && e.preco > 0 && e.motivo === null);
});
