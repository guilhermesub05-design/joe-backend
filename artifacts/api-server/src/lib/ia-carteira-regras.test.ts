import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  TOKENS_POR_PLANO, tokensPorPlano, pacoteDeRecarga, cicloDe, renovaEm, partilhaDoDebito, situacao, tokensParaTexto,
  referenciaDaRecarga, recargaDaReferencia, recadoSemSaldo,
} from "./ia-carteira-regras.ts";

describe("os créditos de IA", () => {
  it("a cota de cada plano, e a variável que muda sem publicar", () => {
    // melhorias-54: os tokens desceram um degrau com as funcionalidades (o Standard sem IA; o Ultra com 5 mi).
    // Issue #9: a franquia da tabela 2027 em conversas (500, 1.500, 3.000) × 4.000 tokens.
    // Reformulação PME (#17): 300, 1.000 e 2.500 conversas.
    assert.deepEqual(TOKENS_POR_PLANO, { free: 0, standard: 0, pro: 1_200_000, business: 4_000_000, ultra: 10_000_000 });
    assert.deepEqual(tokensPorPlano("standard=2000000, pro=abc,xyz=5"), { free: 0, standard: 2_000_000, pro: 1_200_000, business: 4_000_000, ultra: 10_000_000 });
    assert.deepEqual(tokensPorPlano(undefined), TOKENS_POR_PLANO);
  });
  it("o pacote (grade enxuta, #37): +1 milhão (250 conversas) por R$ 39, ou o da variável", () => {
    assert.deepEqual(pacoteDeRecarga(undefined), { tokens: 1_000_000, centavos: 3900 });
    assert.deepEqual(pacoteDeRecarga("2000000:5000"), { tokens: 2_000_000, centavos: 5000 });
    assert.deepEqual(pacoteDeRecarga("0:10"), { tokens: 1_000_000, centavos: 3900 });
  });
  it("o ciclo é o mês de Brasília, e renova no dia 1º", () => {
    assert.equal(cicloDe(new Date("2026-12-01T02:00:00Z")), "2026-11");
    assert.equal(cicloDe(new Date("2026-12-01T03:00:00Z")), "2026-12");
    assert.equal(renovaEm(new Date("2026-11-06T15:00:00Z")), "2026-12-01");
    assert.equal(renovaEm(new Date("2026-12-20T15:00:00Z")), "2027-01-01");
  });
  it("o débito sai primeiro da cota do plano e depois do avulso", () => {
    assert.deepEqual(partilhaDoDebito(500, 1000, 200, 0), { doPlano: 500, doAvulso: 0, semSaldo: 0 });
    assert.deepEqual(partilhaDoDebito(500, 1000, 800, 1000), { doPlano: 200, doAvulso: 300, semSaldo: 0 });
    assert.deepEqual(partilhaDoDebito(500, 1000, 1000, 100), { doPlano: 0, doAvulso: 100, semSaldo: 400 });
    assert.deepEqual(partilhaDoDebito(500, 1000, 1500, 0), { doPlano: 0, doAvulso: 0, semSaldo: 500 });
  });
  it("a situação: ok, alerta com 10% ou menos, esgotado sem nada", () => {
    assert.equal(situacao(1_000_000, 100_000, 0).nivel, "ok");
    assert.equal(situacao(1_000_000, 900_000, 0).nivel, "alerta");
    assert.equal(situacao(1_000_000, 900_000, 1_000_000).nivel, "ok");
    assert.equal(situacao(1_000_000, 1_000_000, 0).nivel, "esgotado");
    assert.equal(situacao(1_000_000, 1_000_000, 50).nivel, "alerta");
    const s = situacao(1_000_000, 1_200_000, 0);
    assert.equal(s.restantePlano, 0);
    assert.equal(s.percentualPlano, 100);
    assert.equal(situacao(0, 0, 0).nivel, "esgotado"); // o Gratuito não tem IA
  });
  it("tokens para gente", () => {
    assert.equal(tokensParaTexto(2_500_000), "2,5 mi");
    assert.equal(tokensParaTexto(1_000_000), "1 mi");
    assert.equal(tokensParaTexto(820_400), "820 mil");
    assert.equal(tokensParaTexto(950), "950");
  });
  it("a referência da recarga vai e volta, e qualquer outra coisa é ignorada", () => {
    assert.equal(referenciaDaRecarga(42), "recarga_ia:42");
    assert.equal(recargaDaReferencia("recarga_ia:42"), 42);
    assert.equal(recargaDaReferencia("empresa:42"), null);
    assert.equal(recargaDaReferencia("recarga_ia:-1"), null);
    assert.equal(recargaDaReferencia(null), null);
  });
  it("o recado do bloqueio diz o que fazer e que o resto continua", () => {
    const r = recadoSemSaldo();
    assert.match(r, /\+250 conversas por R\$\s?39,00/);
    assert.match(r, /continua funcionando/);
  });
});

it("issue #33: o pacote confirmado fala em conversas, não em tokens", async () => {
  const { textoDaRecargaConfirmada, TOKENS_POR_CONVERSA } = await import("./ia-carteira-regras.ts");
  assert.equal(textoDaRecargaConfirmada(250 * TOKENS_POR_CONVERSA), "+250 conversas de IA na conta da empresa (não expiram).");
  assert.equal(textoDaRecargaConfirmada(TOKENS_POR_CONVERSA), "+1 conversa de IA na conta da empresa (não expiram).");
  assert.doesNotMatch(textoDaRecargaConfirmada(1_000_000), /token/i);
});
