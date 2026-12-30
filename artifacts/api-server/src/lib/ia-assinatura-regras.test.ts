import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  escolherProvedor,
  chaveOpenAiParecePlausivel,
  descreverOrigemDaIA,
  contaDaChave,
  recadoDaContaQueFalhou,
  recadoSemConta,
  statusDoErro,
  RECADO_SEM_CONTA,
} from "./ia-assinatura-regras.ts";

const CHAVE = "sk-proj-abc123def456ghi789jkl012mno345pqr";

describe("chaveOpenAiParecePlausivel", () => {
  test("aceita os três formatos que a OpenAI emite hoje", () => {
    for (const k of [
      "sk-abc123def456ghi789jkl012",
      "sk-proj-abc123def456ghi789jkl012",
      "sk-svcacct-abc123def456ghi789jkl",
    ]) {
      assert.equal(chaveOpenAiParecePlausivel(k), true, k);
    }
  });

  test("recusa o que a pessoa costuma colar por engano", () => {
    const enganos: [string, string][] = [
      ["", "vazio"],
      ["   ", "só espaço"],
      ["minhasenha123", "senha da conta"],
      ["leandro@empresa.com", "e-mail"],
      ["Bearer sk-abc123def456ghi789jkl", "copiou o cabeçalho junto"],
      ["sk-abc 123def456ghi789jkl012", "colou com espaço no meio"],
      ["sk-abc123def\n456ghi789jkl012", "quebra de linha NO MEIO — colar torto"],
      ["sk-curta", "curta demais para ser chave"],
      ["AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ123", "chave do Gemini no campo errado"],
    ];
    for (const [k, porque] of enganos) {
      assert.equal(chaveOpenAiParecePlausivel(k), false, porque);
    }
  });

  test("apara espaço e quebra de linha em volta, que é como o colar costuma vir", () => {
    assert.equal(chaveOpenAiParecePlausivel(`  ${CHAVE}  `), true);
    assert.equal(chaveOpenAiParecePlausivel(`${CHAVE}\n`), true, "copiar do site traz \\n no fim");
    assert.equal(chaveOpenAiParecePlausivel(`\n  ${CHAVE}\n`), true);
  });

  test("null e undefined não explodem", () => {
    assert.equal(chaveOpenAiParecePlausivel(null), false);
    assert.equal(chaveOpenAiParecePlausivel(undefined), false);
  });
});

describe("escolherProvedor", () => {
  test("REGRA DE OURO: o Copilot NUNCA sai do Gemini, mesmo com chave OpenAI", () => {
    assert.equal(escolherProvedor({ chaveOpenAi: CHAVE, tarefa: "copilot" }), "gemini");
  });

  test("com chave, o texto sai na assinatura do cliente", () => {
    assert.equal(escolherProvedor({ chaveOpenAi: CHAVE, tarefa: "texto" }), "openai");
  });

  test("sem chave, tudo continua no Gemini da plataforma", () => {
    for (const k of [null, undefined, "", "   "]) {
      assert.equal(escolherProvedor({ chaveOpenAi: k, tarefa: "texto" }), "gemini");
    }
  });

  test("chave implausível NÃO desvia a chamada — cai no Gemini em vez de falhar", () => {
    // Importa: se a pessoa colou a senha do ChatGPT, o JOE continua funcionando
    // pelo Gemini em vez de dar erro em toda tela. O aviso vai na tela de
    // Configurações, não na cara de quem está usando o CRM.
    assert.equal(escolherProvedor({ chaveOpenAi: "minhasenha", tarefa: "texto" }), "gemini");
  });
});

describe("descreverOrigemDaIA — o que a tela conta ao usuário", () => {
  test("sem chave: a empresa cliente fica sem IA até conectar; a da plataforma usa a dela", () => {
    // Issue #35: uma frase só — a empresa cliente também usa a IA do JOE (nada de "desligada até conectar").
    const t = descreverOrigemDaIA(null);
    assert.equal(t, descreverOrigemDaIA(null, true));
    assert.doesNotMatch(t, /desligada/i);
    // Issue #33: o mesmo modo que a Minha IA mostra — a IA do JOE, com as conversas do plano.
    assert.match(descreverOrigemDaIA(null, true), /IA do JOE, com as conversas do plano/);
    assert.doesNotMatch(descreverOrigemDaIA(null, true), /desligada|plataforma/i);
    assert.match(descreverOrigemDaIA("nao-e-chave", true), /não parece uma chave.*IA do JOE, com as conversas do plano/);
  });

  test("com chave boa, confirma de qual conta e que o custo é direto lá", () => {
    assert.match(descreverOrigemDaIA(CHAVE), /conta de IA da sua empresa \(OpenAI\)/);
    assert.match(descreverOrigemDaIA("sk-or-v1-" + "a".repeat(40)), /\(OpenRouter\).*cobrado direto lá/);
  });

  test("com chave torta, diz que não pegou — em vez de fingir que pegou", () => {
    const t = descreverOrigemDaIA("minhasenha123");
    assert.match(t, /não parece/i);
    assert.match(descreverOrigemDaIA("minhasenha123", true), /não parece.*IA do JOE, com as conversas do plano/);
  });

  test("as três mensagens são diferentes entre si", () => {
    const tres = [descreverOrigemDaIA(null), descreverOrigemDaIA(CHAVE), descreverOrigemDaIA("senha")];
    assert.equal(new Set(tres).size, 3);
  });
});

describe("melhorias-101 — a conta de IA do cliente", () => {
  test("a chave diz a conta: sk-or- é a OpenRouter; o resto sk-, a OpenAI; o que não é chave, nenhuma", () => {
    assert.equal(contaDaChave("sk-or-v1-" + "b".repeat(48)), "openrouter");
    assert.equal(contaDaChave(CHAVE), "openai");
    assert.equal(contaDaChave("sk-or-"), null, "curta demais");
    assert.equal(contaDaChave("minha senha"), null);
    assert.equal(contaDaChave(null), null);
  });

  test("a frase de cada falha da conta: sem crédito, chave recusada, limite, fora do ar", () => {
    const or = "sk-or-v1-" + "c".repeat(48);
    assert.match(recadoDaContaQueFalhou(new Error("OpenRouter (conta do cliente): HTTP 402 Insufficient credits"), or), /sem crédito.*OpenRouter/);
    assert.match(recadoDaContaQueFalhou(new Error("x: HTTP 401"), or), /recusou a chave/);
    assert.match(recadoDaContaQueFalhou(new Error("x: HTTP 403"), CHAVE), /OpenAI recusou/);
    assert.match(recadoDaContaQueFalhou(new Error("x: HTTP 429"), or), /limite de uso/);
    assert.match(recadoDaContaQueFalhou(new Error("fetch failed"), or), /não respondeu agora/);
    assert.equal(statusDoErro(new Error("OpenRouter: HTTP 402 {}")), 402);
    assert.equal(statusDoErro("sem status"), null);
  });

  test("sem conta: a frase de conectar; chave que não é chave: a de trocar; a parte que ainda não sai pela conta, dita", () => {
    assert.equal(recadoSemConta(null), RECADO_SEM_CONTA);
    assert.match(RECADO_SEM_CONTA, /Minha IA \(menu Inteligência\)/);
    assert.match(recadoSemConta("minhasenha"), /não é uma chave de API/);
    assert.match(recadoSemConta(CHAVE), /ainda não sai pela conta/);
  });
});
