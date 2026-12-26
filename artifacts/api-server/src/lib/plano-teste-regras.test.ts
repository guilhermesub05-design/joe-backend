import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_DIAS_DE_TESTE, avisoDeTeste, diasRestantes, fimDoTeste,
  planoEmVigor, situacaoDoTeste, testeAtivo, testeEmVigor, type PlanoChave, type Teste,
} from "./plano-teste-regras.ts";
import { PLANOS, NOME_PLANO } from "./plano-regras.ts";

// A ordem vem do plano-regras de propósito: se um plano novo entrar lá, estes
// testes passam a exercitá-lo sem ninguém lembrar de vir aqui.
const ORDEM = PLANOS as readonly PlanoChave[];
const nome = (p: PlanoChave) => NOME_PLANO[p];

const AGORA = new Date("2026-09-16T12:00:00Z");
const daqui = (dias: number) => new Date(AGORA.getTime() + dias * 86400000);
const teste = (plano: PlanoChave, dias: number, encerradoEm: Date | null = null): Teste =>
  ({ plano, expiraEm: daqui(dias), encerradoEm });

const vigor = (contratado: PlanoChave, testes: Teste[] | Teste | null, agora = AGORA) =>
  planoEmVigor({ contratado, testes, agora, ordem: ORDEM, nomeDoPlano: nome });

describe("o teste está valendo?", () => {
  test("vale enquanto não expirou", () => {
    assert.equal(testeAtivo(teste("pro", 1), AGORA), true);
    assert.equal(testeAtivo(teste("pro", 0.5), AGORA), true);
  });

  test("não vale depois do prazo", () => {
    assert.equal(testeAtivo(teste("pro", -1), AGORA), false);
  });

  test("o instante exato da expiração já não vale", () => {
    // Borda de igualdade: com `>=` no lugar de `>`, o teste duraria um
    // instante a mais. Não muda a vida de ninguém, mas é o tipo de frouxidão
    // que depois vira "por que a cobrança não começou?".
    assert.equal(testeAtivo({ plano: "pro", expiraEm: AGORA }, AGORA), false);
  });

  test("encerrado na mão não vale, mesmo dentro do prazo", () => {
    // O botão de encerrar antes da hora precisa funcionar de verdade: um
    // cliente que abusou do teste não pode continuar dentro dele.
    assert.equal(testeAtivo(teste("pro", 10, daqui(-1)), AGORA), false);
  });

  test("nulo e indefinido não explodem", () => {
    assert.equal(testeAtivo(null, AGORA), false);
    assert.equal(testeAtivo(undefined, AGORA), false);
  });
});

describe("a situação no histórico", () => {
  test("ativo, encerrado e expirado são três histórias", () => {
    assert.equal(situacaoDoTeste(teste("pro", 10), AGORA), "ativo");
    assert.equal(situacaoDoTeste(teste("pro", -1), AGORA), "expirado");
    assert.equal(situacaoDoTeste(teste("pro", 10, daqui(-1)), AGORA), "encerrado");
  });

  test("encerrado antes do prazo continua 'encerrado' depois que o prazo passa", () => {
    // Quem cortou a cortesia cortou — o histórico não pode reescrever isso
    // como "correu até o fim" só porque a data original ficou para trás.
    assert.equal(situacaoDoTeste(teste("pro", -5, daqui(-20)), AGORA), "encerrado");
  });

  test("no instante exato do prazo já é expirado, como na trava", () => {
    // A mesma borda do testeAtivo. Se as duas divergissem, o histórico diria
    // "ativo" de um teste que a trava já não aplica.
    assert.equal(situacaoDoTeste({ plano: "pro", expiraEm: AGORA }, AGORA), "expirado");
  });

  test("PROPRIEDADE: 'ativo' no histórico ⇔ testeAtivo", () => {
    for (const dias of [-30, -1, -0.001, 0, 0.001, 1, 30]) {
      for (const enc of [null, daqui(-2), daqui(-0.5)]) {
        const t = teste("standard", dias, enc);
        assert.equal(situacaoDoTeste(t, AGORA) === "ativo", testeAtivo(t, AGORA), `dias=${dias} encerrado=${enc?.toISOString()}`);
      }
    }
  });
});

describe("testes de Standard e de Pro convivem", () => {
  test("com os dois ativos, vale o maior", () => {
    const t = testeEmVigor([teste("standard", 20), teste("pro", 5)], AGORA, ORDEM);
    assert.equal(t?.plano, "pro", "tirar o que você acabou de oferecer é o pior desfecho");
  });

  test("acabando o Pro, o Standard que ainda corre volta a valer", () => {
    const testes = [teste("standard", 20), teste("pro", 5)];
    const depois = new Date(AGORA.getTime() + 10 * 86400000);
    assert.equal(testeEmVigor(testes, depois, ORDEM)?.plano, "standard");
  });

  test("dois testes do MESMO plano: fica o que dura mais", () => {
    // Acontece quando alguém concede de novo sem ver que já havia um. O
    // cliente não pode perder dia de cortesia por causa disso.
    const t = testeEmVigor([teste("pro", 3), teste("pro", 30)], AGORA, ORDEM);
    assert.equal(diasRestantes(t!, AGORA), 30);
  });

  test("só os expirados: nenhum vale", () => {
    assert.equal(testeEmVigor([teste("pro", -5), teste("standard", -1)], AGORA, ORDEM), null);
  });

  test("lista vazia, nula e indefinida", () => {
    for (const v of [[], null, undefined]) assert.equal(testeEmVigor(v, AGORA, ORDEM), null);
  });
});

describe("dias restantes, do ponto de vista de quem lê", () => {
  test("arredonda para cima", () => {
    // 30 horas é "2 dias" na tela. Para baixo, quem tem 23 horas de acesso
    // leria "0 dias" e acharia que já acabou.
    assert.equal(diasRestantes(teste("pro", 1.25), AGORA), 2);
    assert.equal(diasRestantes(teste("pro", 0.1), AGORA), 1);
    assert.equal(diasRestantes(teste("pro", 30), AGORA), 30);
  });

  test("expirado é zero, nunca negativo", () => {
    assert.equal(diasRestantes(teste("pro", -3), AGORA), 0);
    assert.equal(diasRestantes({ plano: "pro", expiraEm: AGORA }, AGORA), 0);
  });
});

describe("o aviso só aparece quando adianta avisar", () => {
  test("cala a boca enquanto sobra tempo", () => {
    // Contador aceso o mês inteiro vira paisagem, e aí não avisa nada no dia
    // em que precisaria avisar.
    assert.equal(avisoDeTeste(30, "Pro"), null);
    assert.equal(avisoDeTeste(8, "Pro"), null);
  });

  test("fala na última semana", () => {
    assert.match(avisoDeTeste(7, "Pro")!, /7 dias/);
    assert.match(avisoDeTeste(3, "Pro")!, /3 dias/);
  });

  test("um dia é 'amanhã', não '1 dias'", () => {
    assert.equal(avisoDeTeste(1, "Pro"), "Seu teste do Pro termina amanhã.");
  });

  test("acabado não avisa mais", () => {
    assert.equal(avisoDeTeste(0, "Pro"), null);
    assert.equal(avisoDeTeste(-2, "Pro"), null);
  });

  test("o nome do plano aparece na frase", () => {
    assert.match(avisoDeTeste(2, "Standard")!, /Standard/);
  });
});

describe("o plano em vigor", () => {
  test("sem teste, é o contratado", () => {
    const v = vigor("free", null);
    assert.equal(v.plano, "free");
    assert.equal(v.emTeste, false);
    assert.equal(v.aviso, null);
  });

  test("com teste ativo, vale o do teste", () => {
    const v = vigor("free", teste("pro", 10));
    assert.equal(v.plano, "pro");
    assert.equal(v.contratado, "free", "o contratado continua visível para a cobrança");
    assert.equal(v.emTeste, true);
    assert.equal(v.diasRestantes, 10);
  });

  test("teste expirado devolve o contratado", () => {
    const v = vigor("free", teste("pro", -1));
    assert.equal(v.plano, "free");
    assert.equal(v.emTeste, false);
  });

  test("TESTE SÓ SOBE: quem contratou o Pro não é rebaixado por um teste do Standard", () => {
    // Acontece de verdade: o cliente experimenta o Standard, gosta, assina o
    // Pro, e o teste continua correndo. Rebaixá-lo aqui seria tirar o que ele
    // acabou de pagar.
    const v = vigor("pro", teste("standard", 10));
    assert.equal(v.plano, "pro");
    assert.equal(v.emTeste, false, "nem sequer conta como teste — ele não está emprestando nada");
    assert.equal(v.aviso, null, "e não avisa que 'vai perder acesso', porque não vai");
  });

  test("teste do mesmo plano contratado não vira aviso", () => {
    const v = vigor("standard", teste("standard", 3));
    assert.equal(v.plano, "standard");
    assert.equal(v.emTeste, false);
    assert.equal(v.aviso, null);
  });

  test("o aviso sai junto quando está perto do fim", () => {
    const v = vigor("free", teste("pro", 2));
    assert.match(v.aviso!, /termina em 2 dias/);
    assert.match(v.aviso!, /Essencial/); // issue #17: a chave "pro" é vendida como Essencial
  });

  test("aceita um teste solto ou uma lista", () => {
    assert.equal(vigor("free", teste("pro", 5)).plano, "pro");
    assert.equal(vigor("free", [teste("pro", 5)]).plano, "pro");
  });

  test("a empresa sobe ao longo do teste e nada quebra", () => {
    const t = teste("pro", 20);
    assert.equal(vigor("free", t).plano, "pro", "começa emprestado");
    assert.equal(vigor("standard", t).plano, "pro", "assinou o Standard: o teste ainda soma");
    assert.equal(vigor("pro", t).emTeste, false, "assinou o Pro: o teste deixa de importar");
  });
});

describe("o prazo do teste", () => {
  test("dias viram uma data no futuro", () => {
    const fim = fimDoTeste(30, AGORA);
    assert.equal(fim?.toISOString(), daqui(30).toISOString());
  });

  test("recusa prazo que não é prazo", () => {
    // Estes chegam de um formulário. Zero e negativo dariam um teste já
    // vencido; fração daria um teste de horas com cara de dias.
    for (const ruim of [0, -1, 0.5, NaN, Infinity, -Infinity]) {
      assert.equal(fimDoTeste(ruim, AGORA), null, String(ruim));
    }
  });

  test("corta a fração em vez de arredondar", () => {
    // 30,9 dias é "30 dias". Arredondar para cima daria um dia de brinde que
    // ninguém pediu, e a data na tela não bateria com o que foi digitado.
    assert.equal(fimDoTeste(30.9, AGORA)?.toISOString(), daqui(30).toISOString());
  });

  test("tem teto, para um dedo escorregado não virar acesso vitalício", () => {
    assert.ok(fimDoTeste(MAX_DIAS_DE_TESTE, AGORA) instanceof Date);
    assert.equal(fimDoTeste(MAX_DIAS_DE_TESTE + 1, AGORA), null);
    assert.equal(fimDoTeste(99999, AGORA), null);
  });
});

describe("o relógio é o do servidor", () => {
  test("a mesma empresa, em dois instantes, dá respostas diferentes", () => {
    // O que garante que o teste expire é `agora` entrar como argumento e vir
    // do servidor. Se algum dia alguém trocar isto por new Date() lá dentro,
    // tudo bem — mas se trocar pela hora do navegador, basta atrasar o relógio
    // do cliente para o teste nunca acabar.
    const t = teste("pro", 5);
    assert.equal(vigor("free", t, AGORA).plano, "pro");
    assert.equal(vigor("free", t, daqui(6)).plano, "free");
  });
});
