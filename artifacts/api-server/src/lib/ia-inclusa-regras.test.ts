// Issue #7: a IA inclusa — medida em conversas, a franquia, o teste, o teto da gestão, os avisos e o custo.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  situacao, conversasDeTokens, conversasRestantes, conversasParaTexto, cotaComTeste, bateuTetoDaGestao, recadoDoTeto,
  recadoSemSaldo, recadoDoAlerta, pacoteDeRecarga, tokensPorPlano, REGRA_DA_CONVERSA, CONVERSAS_NO_TESTE, MAX_PACOTES_NO_MES, TOKENS_POR_CONVERSA,
} from "./ia-carteira-regras.ts";
import { CONVERSAS_DO_PERSONALIZADO } from "./ia-carteira-regras.ts";
import { precoDoModelo, custoUsd, lerTabelaDeCustos, margemDoMes, CUSTOS_PADRAO } from "./ia-custo-regras.ts";

test("medição: tokens viram conversas (usado arredondado para cima, o que resta para baixo) e a regra fica escrita", () => {
  assert.equal(TOKENS_POR_CONVERSA, 4000);
  assert.equal(conversasDeTokens(21), 1, "uma pergunta curta aparece como 1 conversa, nunca 0,005");
  assert.equal(conversasDeTokens(8001), 3);
  assert.equal(conversasRestantes(7999), 1);
  assert.equal(conversasParaTexto(1_000_000), "250 conversas");
  assert.match(REGRA_DA_CONVERSA, /1 conversa = 4\.000 tokens/); assert.match(REGRA_DA_CONVERSA, /arredondado para cima/);
});

test("franquia por plano (régua PME): Starter 0, Essential 300, Pro 1.000, Scale 2.500, Custom 500; teste de 14 dias: 100", () => {
  const t = tokensPorPlano("");
  assert.deepEqual([t.standard, t.pro, t.business, t.ultra].map(conversasRestantes), [0, 300, 1000, 2500]);
  assert.equal(CONVERSAS_DO_PERSONALIZADO, 500);
  assert.equal(conversasRestantes(cotaComTeste(t.business, true)), CONVERSAS_NO_TESTE);
  assert.equal(cotaComTeste(t.business, false), t.business);
});

test("avisos aos 80% e aos 100%: o nível da carteira", () => {
  const cota = 2_000_000;
  assert.equal(situacao(cota, cota * 0.79, 0).nivel, "ok");
  assert.equal(situacao(cota, cota * 0.8, 0).nivel, "alerta");
  assert.equal(situacao(cota, cota, 0).nivel, "esgotado");
  assert.equal(situacao(cota, cota, 1_000_000).nivel, "ok", "o pacote extra volta a liberar");
  assert.match(recadoDoAlerta(situacao(cota, cota * 0.8, 0)), /80% das conversas de IA do mês: restam 100 conversas/);
});

test("teto: acabou a franquia, a IA para com a frase do pacote extra; o teto da gestão segura o mês", () => {
  assert.match(recadoSemSaldo(), /compre \+250 conversas por R\$\s39,00/u); assert.match(recadoSemSaldo(), /resto do JOE continua/);
  assert.deepEqual(pacoteDeRecarga(), { tokens: 1_000_000, centavos: 3900 }, "+250 conversas por R$ 39 (#37)");
  assert.equal(MAX_PACOTES_NO_MES, 10);
  assert.equal(bateuTetoDaGestao(399 * 4000, 400), false);
  assert.equal(bateuTetoDaGestao(400 * 4000, 400), true);
  assert.equal(bateuTetoDaGestao(10 ** 9, null), false);
  assert.match(recadoDoTeto(400), /teto de 400 conversas/);
});

test("custo por empresa: o preço do modelo (exato, por prefixo ou o padrão) e a margem do mês", () => {
  assert.deepEqual(precoDoModelo("openai/gpt-4o-mini"), { entrada: 0.15, saida: 0.6 });
  assert.deepEqual(precoDoModelo("models/gemini-3.6-flash-lite"), precoDoModelo("gemini-3.6-flash"));
  assert.deepEqual(precoDoModelo("desconhecido/x"), CUSTOS_PADRAO.padrao);
  assert.equal(custoUsd({ modelo: "openai/gpt-4o-mini", entrada: 1_000_000, saida: 1_000_000 }), 0.75);
  const m = margemDoMes({ custoUsd: 10, dolar: 5.5, mensalidade: 397, receitaPacotes: 30 });
  assert.deepEqual(m, { custo: 55, margem: 372, noPrejuizo: false });
  assert.equal(margemDoMes({ custoUsd: 100, dolar: 5.5, mensalidade: 397, receitaPacotes: 0 }).noPrejuizo, true);
  const t = lerTabelaDeCustos({ dolar: "5,8", modelos: { "Openai/GPT-4o": { entrada: "2,5", saida: "10" } } });
  assert.deepEqual(t.erros, []); assert.equal(t.tabela.dolar, 5.8); assert.deepEqual(t.tabela.modelos["openai/gpt-4o"], { entrada: 2.5, saida: 10 });
  assert.ok(lerTabelaDeCustos({ dolar: 0 }).erros.length);
});
