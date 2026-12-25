import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  lerTreinos, lerPromptMestre, textoDoTreino, idDoTreino, limiteDeLeitura,
  LIMITE_CONTEUDO, LIMITE_CATEGORIA, MAX_ITENS_POR_ENVIO,
} from "./joe-memoria-regras.ts";

describe("lerTreinos — o que vira treino gravável", () => {
  test("um treino avulso", () => {
    const r = lerTreinos({ categoria: " objeções ", conteudo: " Preço: reforce valor. " });
    assert.deepEqual(r, { ok: true, valor: [{ categoria: "objeções", conteudo: "Preço: reforce valor." }] });
  });

  test("um lote", () => {
    const r = lerTreinos({ itens: [{ categoria: "a", conteudo: "x" }, { categoria: "b", conteudo: "y" }] });
    assert.equal(r.ok, true);
    assert.equal((r as { valor: unknown[] }).valor.length, 2);
  });

  test("um item ruim recusa o lote INTEIRO — gravar metade e dizer ok esconde o que ficou", () => {
    for (const ruim of [{ categoria: "", conteudo: "x" }, { categoria: "a" }, null, "texto solto", 42, [], { categoria: 1, conteudo: 2 }]) {
      const r = lerTreinos({ itens: [{ categoria: "ok", conteudo: "ok" }, ruim] });
      assert.equal(r.ok, false, JSON.stringify(ruim));
    }
  });

  test("corpo vazio, estranho ou lote vazio não grava nada", () => {
    for (const corpo of [undefined, null, "", {}, { itens: [] }, 7]) {
      assert.equal(lerTreinos(corpo).ok, false, JSON.stringify(corpo));
    }
  });

  test("tamanhos: categoria, conteúdo e quantidade têm teto", () => {
    assert.equal(lerTreinos({ categoria: "c".repeat(LIMITE_CATEGORIA), conteudo: "x" }).ok, true);
    assert.equal(lerTreinos({ categoria: "c".repeat(LIMITE_CATEGORIA + 1), conteudo: "x" }).ok, false);
    assert.equal(lerTreinos({ categoria: "c", conteudo: "x".repeat(LIMITE_CONTEUDO) }).ok, true);
    assert.equal(lerTreinos({ categoria: "c", conteudo: "x".repeat(LIMITE_CONTEUDO + 1) }).ok, false);
    const cheio = Array.from({ length: MAX_ITENS_POR_ENVIO }, () => ({ categoria: "c", conteudo: "x" }));
    assert.equal(lerTreinos({ itens: cheio }).ok, true);
    assert.equal(lerTreinos({ itens: [...cheio, { categoria: "c", conteudo: "x" }] }).ok, false);
  });
});

describe("lerPromptMestre", () => {
  test("aceita texto, recusa vazio e só-espaço", () => {
    assert.deepEqual(lerPromptMestre({ conteudo: "  Você é o JOE.  " }), { ok: true, valor: "Você é o JOE." });
    for (const c of ["", "   ", null, undefined, 3, {}]) {
      assert.equal(lerPromptMestre({ conteudo: c }).ok, false, JSON.stringify(c));
    }
    assert.equal(lerPromptMestre(undefined).ok, false);
  });

  test("tem teto", () => {
    assert.equal(lerPromptMestre({ conteudo: "p".repeat(LIMITE_CONTEUDO) }).ok, true);
    assert.equal(lerPromptMestre({ conteudo: "p".repeat(LIMITE_CONTEUDO + 1) }).ok, false);
  });
});

describe("o formato gravado é o mesmo de antes", () => {
  test("[CATEGORIA] conteúdo — treinos antigos e novos leem igual", () => {
    assert.equal(textoDoTreino({ categoria: "objeções", conteudo: "Preço" }), "[OBJEÇÕES] Preço");
  });
  test("id treino_<ms>_<n>", () => {
    assert.equal(idDoTreino(1700000000000, 3), "treino_1700000000000_3");
  });
});

describe("limiteDeLeitura", () => {
  test("padrão 50, entre 1 e 200, lixo cai no padrão", () => {
    assert.equal(limiteDeLeitura(undefined), 50);
    assert.equal(limiteDeLeitura(""), 50);
    assert.equal(limiteDeLeitura("abc"), 50);
    assert.equal(limiteDeLeitura("20"), 20);
    assert.equal(limiteDeLeitura(["30", "40"]), 30);
    assert.equal(limiteDeLeitura(0), 1);
    assert.equal(limiteDeLeitura(-5), 1);
    assert.equal(limiteDeLeitura(10_000), 200);
    assert.equal(limiteDeLeitura(12.9), 12);
  });
});
