import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PROVEDORES, ORDEM_DOS_PROVEDORES, provedorDaChave, mascararChave, custoPorConversa, baseDoProvedor, modeloDoProvedor,
  pedidoDeTeste, resultadoDoTeste, catalogoParaTela, consumoPorProvedor, TABELA_DE_PRECOS_EM, mesDaTabela,
} from "./ia-provedores-regras.ts";
import { contaDaChave, chaveOpenAiParecePlausivel, NOME_DA_CONTA } from "./ia-assinatura-regras.ts";

const K = {
  anthropic: "sk-ant-api03-" + "a".repeat(40), openai: "sk-proj-" + "b".repeat(40), openrouter: "sk-or-v1-" + "c".repeat(40),
  google: "AIza" + "D".repeat(35), meta: "LLM|123456789|" + "e".repeat(30),
};

test("#38: a chave diz o provedor (Anthropic, OpenAI, OpenRouter, Google, Meta); lixo não é chave", () => {
  for (const [p, k] of Object.entries(K)) { assert.equal(provedorDaChave(k), p, p); assert.equal(contaDaChave(k), p); assert.ok(chaveOpenAiParecePlausivel(k)); }
  for (const lixo of ["", "minhasenha123", "sk-curta", "AIza123", "LLM|x", "sk-ant-api03 com espaço aaaaaaaaaaaaaaaa"]) assert.equal(provedorDaChave(lixo), null, lixo);
  assert.equal(NOME_DA_CONTA.meta, "Meta");
});

test("#38: a máscara nunca carrega a chave — o começo do provedor e os 4 últimos", () => {
  assert.equal(mascararChave(K.anthropic), "sk-ant-••••aaaa");
  assert.equal(mascararChave(K.google), "AIza••••DDDD");
  assert.equal(mascararChave(K.meta), "LLM|••••eeee");
  for (const k of Object.values(K)) assert.ok(mascararChave(k)!.length < 20 && !mascararChave(k)!.includes(k.slice(8, 20)));
  assert.equal(mascararChave(null), null);
});

test("#38: cada provedor com endereço compatível, modelo recomendado e testado, links e passo a passo", () => {
  assert.deepEqual([...ORDEM_DOS_PROVEDORES], ["anthropic", "openai", "google", "meta"]);
  for (const k of ORDEM_DOS_PROVEDORES) {
    const p = PROVEDORES[k];
    assert.match(p.base, /^https:\/\//); assert.ok(p.modelos.some((m) => m.id === p.modelo), `${k}: o recomendado está na lista`);
    assert.ok(p.creditos.startsWith("https://") && p.chaves.startsWith("https://") && p.passos.length >= 3);
  }
  assert.equal(baseDoProvedor(PROVEDORES.google, { IA_BASE_GOOGLE: "http://127.0.0.1:9/x/" }), "http://127.0.0.1:9/x");
  assert.equal(modeloDoProvedor(PROVEDORES.anthropic, { IA_MODELO_ANTHROPIC: "claude-sonnet-4-5" }), "claude-sonnet-4-5");
  const cat = catalogoParaTela();
  assert.ok(!/(sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|LLM\|[0-9])/.test(JSON.stringify(cat)), "o catálogo não tem segredo");
});

test("#38: custo estimado por conversa (3.000 de entrada + 1.000 de saída, preço de tabela)", () => {
  assert.deepEqual(custoPorConversa({ precoUsd: { entrada: 1, saida: 5 } }, 5), { usd: 0.008, brl: 0.04 });
  assert.equal(custoPorConversa(PROVEDORES.openai).usd, 0.00105);
  assert.equal(mesDaTabela("2026-12"), "dez/2026");
  assert.ok(catalogoParaTela().every((p) => p.tabela === mesDaTabela(TABELA_DE_PRECOS_EM)), "cada custo diz de quando é a tabela");
});

test("#38: o teste de conexão — 1 token no modelo recomendado, e a frase pelo status (sem a chave)", () => {
  const r = pedidoDeTeste(PROVEDORES.meta, ` ${K.meta} `, { IA_BASE_META: "http://mock/v1" });
  assert.equal(r.url, "http://mock/v1/chat/completions");
  assert.equal((r.init.headers as Record<string, string>).Authorization, `Bearer ${K.meta}`);
  const corpo = JSON.parse(r.init.body);
  assert.deepEqual([corpo.model, corpo.max_tokens], [PROVEDORES.meta.modelo, 1]);
  assert.equal(resultadoDoTeste("Anthropic", 200).ok, true);
  assert.match(resultadoDoTeste("Anthropic", 401).mensagem, /recusou a chave/);
  assert.match(resultadoDoTeste("OpenAI", 402).mensagem, /sem crédito/);
  assert.match(resultadoDoTeste("Google", 404).mensagem, /modelo recomendado/);
  assert.match(resultadoDoTeste("Meta", null).mensagem, /Não consegui falar/);
});

test("#38: o consumo do mês por provedor e origem, em conversas (4.000 tokens, para cima)", () => {
  const c = consumoPorProvedor([
    { provedor: "anthropic", modelo: "claude-haiku-4-5", origem: "empresa", chamadas: 3, falhas: 1, entrada: 6000, saida: 2001 },
    { provedor: "anthropic", modelo: "claude-sonnet-4-5", origem: "empresa", chamadas: 1, falhas: 0, entrada: 100, saida: 0 },
    { provedor: "gemini", modelo: "gemini-3.6-flash", origem: "plataforma", chamadas: 2, falhas: 0, entrada: 100, saida: 100 },
  ]);
  assert.deepEqual(c.map((x) => [x.provedor, x.origem, x.chamadas, x.falhas, x.conversas]), [["anthropic", "empresa", 4, 1, 3], ["gemini", "plataforma", 2, 0, 1]]);
  assert.deepEqual(c[0]!.modelos, ["claude-haiku-4-5", "claude-sonnet-4-5"]);
});

test("#38: o aviso de 80%/100% e a pausa do agente levam direto à Minha IA, no pacote extra", async () => {
  const { urlDoAviso } = await import("./push-regras.ts");
  assert.equal(urlDoAviso({ aba: "minha-ia", pacote: 1 } as never), "/app?aba=minha-ia&pacote=1");
  const { lerMotivo, descreverDecisao } = await import("./funil/decisoes-regras.ts");
  assert.equal(lerMotivo("ia_sem_franquia"), "ia_sem_franquia");
  const d = descreverDecisao("ia_sem_franquia");
  assert.match(d.titulo, /Agente pausado/); assert.match(d.explicacao, /atendimento humano/); assert.match(d.explicacao, /pacote extra/);
});

test("validação da 130: a chave nova do Google AI Studio (AQ.) é do Google, com máscara própria", () => {
  const nova = "AQ." + "Ab3_-x".repeat(9);
  assert.equal(provedorDaChave(nova), "google");
  assert.equal(contaDaChave(nova), "google");
  assert.equal(mascararChave(nova), "AQ.••••" + nova.slice(-4));
  assert.equal(provedorDaChave("AIza" + "x".repeat(35)), "google", "a clássica continua");
  assert.equal(provedorDaChave("AQ.curta"), null);
});

test("teste do Google pede pouco raciocínio e a demora tem recado próprio", () => {
  const g = JSON.parse(String(pedidoDeTeste(PROVEDORES.google, "AQ." + "x".repeat(40), {}).init.body));
  assert.equal(g.reasoning_effort, "low");
  const o = JSON.parse(String(pedidoDeTeste(PROVEDORES.openai, "sk-" + "x".repeat(40), {}).init.body));
  assert.equal(o.reasoning_effort, undefined, "os outros provedores ficam como estavam");
  const r = resultadoDoTeste("Google (Gemini)", "demorou");
  assert.equal(r.ok, false);
  assert.match(r.mensagem, /demorou mais de \d+ s/);
});
