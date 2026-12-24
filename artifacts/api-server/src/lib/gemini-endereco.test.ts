import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { enderecoGemini } from "./gemini-endereco.ts";

const PROXY = "https://proxy.interno/v1";
const CHAVE_PROXY = "chave-do-proxy";
const CHAVE_GOOGLE = "AIzaSy-chave-real";

describe("sem proxy: fala direto com o Google", () => {
  test("usa a chave real e o endereço padrão", () => {
    const e = enderecoGemini({ GEMINI_API_KEY: CHAVE_GOOGLE });
    assert.equal(e.baseUrl, undefined, "undefined = endereço padrão do Google");
    assert.equal(e.chave, CHAVE_GOOGLE);
    assert.equal(e.viaProxy, false);
  });

  test("a chave do proxy NÃO é usada contra o Google", () => {
    // Mandar a credencial do proxy para o Google dá 401, e o erro na tela
    // falaria de "chave recusada" quando o problema é outro.
    const e = enderecoGemini({ AI_INTEGRATIONS_GEMINI_API_KEY: CHAVE_PROXY });
    assert.equal(e.chave, undefined);
  });

  test("ambiente vazio não inventa nada", () => {
    const e = enderecoGemini({});
    assert.equal(e.baseUrl, undefined);
    assert.equal(e.chave, undefined);
    assert.equal(e.viaProxy, false);
  });
});

describe("com proxy: é ele que conhece o modelo", () => {
  test("pelo par AI_INTEGRATIONS — o caso que quebrou o Agente", () => {
    // O app funcionava por aqui e o Agente ia direto ao Google, com um modelo
    // que só o proxy conhece. O erro na tela dizia "modelo não reconhecido",
    // apontando para o lugar errado.
    const e = enderecoGemini({
      AI_INTEGRATIONS_GEMINI_BASE_URL: PROXY,
      AI_INTEGRATIONS_GEMINI_API_KEY: CHAVE_PROXY,
    });
    assert.equal(e.baseUrl, PROXY);
    assert.equal(e.chave, CHAVE_PROXY);
    assert.equal(e.viaProxy, true);
  });

  test("pela variável direta", () => {
    const e = enderecoGemini({ GEMINI_BASE_URL: PROXY, GEMINI_API_KEY: CHAVE_GOOGLE });
    assert.equal(e.baseUrl, PROXY);
    assert.equal(e.chave, CHAVE_GOOGLE, "sem a do proxy, usa a que existe");
  });

  test("com as duas chaves, a do proxy vem primeiro", () => {
    const e = enderecoGemini({
      GEMINI_BASE_URL: PROXY,
      AI_INTEGRATIONS_GEMINI_API_KEY: CHAVE_PROXY,
      GEMINI_API_KEY: CHAVE_GOOGLE,
    });
    assert.equal(e.chave, CHAVE_PROXY, "é o proxy que vai receber a requisição");
  });

  test("GEMINI_BASE_URL tem precedência sobre a do AI_INTEGRATIONS", () => {
    const e = enderecoGemini({
      GEMINI_BASE_URL: "https://escolhido/v1",
      AI_INTEGRATIONS_GEMINI_BASE_URL: PROXY,
    });
    assert.equal(e.baseUrl, "https://escolhido/v1");
  });
});

describe("sujeira de ambiente não vira endereço", () => {
  test("espaço em volta é aparado", () => {
    const e = enderecoGemini({ GEMINI_BASE_URL: `  ${PROXY}  `, GEMINI_API_KEY: "  k  " });
    assert.equal(e.baseUrl, PROXY);
    assert.equal(e.chave, "k");
  });

  test("variável em branco conta como ausente, não como proxy", () => {
    // `GEMINI_BASE_URL=` no .env é comum — alguém deixou a linha e apagou o
    // valor. Tratar isso como proxy mandaria as requisições para "" .
    for (const vazio of ["", "   ", "\n"]) {
      const e = enderecoGemini({ GEMINI_BASE_URL: vazio, GEMINI_API_KEY: CHAVE_GOOGLE });
      assert.equal(e.viaProxy, false, JSON.stringify(vazio));
      assert.equal(e.baseUrl, undefined);
      assert.equal(e.chave, CHAVE_GOOGLE, "e a chave do Google continua valendo");
    }
  });

  test("chave em branco não vira chave", () => {
    assert.equal(enderecoGemini({ GEMINI_API_KEY: "   " }).chave, undefined);
  });
});

describe("a regra bate com a do lib/gemini.ts", () => {
  // Estas quatro combinações são as que o gemini.ts produz. Se alguém mudar uma
  // das duas regras sem mudar a outra, o Agente volta a falar com um endereço e
  // o resto do app com outro — que é exatamente o defeito que este arquivo
  // existe para não deixar acontecer de novo.
  const casos: [string, Record<string, string>, { baseUrl?: string; chave?: string }][] = [
    ["produção (só a chave do Google)", { GEMINI_API_KEY: CHAVE_GOOGLE }, { baseUrl: undefined, chave: CHAVE_GOOGLE }],
    ["desenvolvimento com proxy", { AI_INTEGRATIONS_GEMINI_BASE_URL: PROXY, AI_INTEGRATIONS_GEMINI_API_KEY: CHAVE_PROXY }, { baseUrl: PROXY, chave: CHAVE_PROXY }],
    ["proxy sem chave própria", { GEMINI_BASE_URL: PROXY, GEMINI_API_KEY: CHAVE_GOOGLE }, { baseUrl: PROXY, chave: CHAVE_GOOGLE }],
    ["nada configurado", {}, { baseUrl: undefined, chave: undefined }],
  ];
  for (const [nome, env, esperado] of casos) {
    test(nome, () => {
      const e = enderecoGemini(env);
      assert.equal(e.baseUrl, esperado.baseUrl);
      assert.equal(e.chave, esperado.chave);
    });
  }
});
