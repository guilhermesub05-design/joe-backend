import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { Agenda, chaveDoJid, chaveFrouxaBR, nomeUtilizavel, digitosDoJid } from "./agenda-contatos.ts";

const PN = "5531998718555@s.whatsapp.net";
const PN_SEM_9 = "553198718555@s.whatsapp.net";
const LID = "214253119883399@lid";

describe("chaves", () => {
  test("separa os dois espaços de endereço", () => {
    assert.equal(chaveDoJid(PN), "pn:5531998718555");
    assert.equal(chaveDoJid(LID), "lid:214253119883399");
  });

  test("ignora o sufixo de dispositivo", () => {
    assert.equal(chaveDoJid("5531998718555:12@s.whatsapp.net"), "pn:5531998718555");
  });

  test("grupo, canal e transmissão não são contato", () => {
    assert.equal(chaveDoJid("12036304@g.us"), null);
    assert.equal(chaveDoJid("120363@newsletter"), null);
    assert.equal(chaveDoJid("status@broadcast"), null);
  });

  test("digitosDoJid aguenta entrada torta", () => {
    assert.equal(digitosDoJid(null), null);
    assert.equal(digitosDoJid(""), null);
    assert.equal(digitosDoJid("@s.whatsapp.net"), null);
  });

  test("nono dígito: com e sem caem na mesma chave frouxa", () => {
    assert.equal(chaveFrouxaBR("5531998718555"), chaveFrouxaBR("553198718555"));
    assert.equal(chaveFrouxaBR("5531998718555"), "br:553198718555");
  });

  test("chave frouxa só vale para celular brasileiro", () => {
    assert.equal(chaveFrouxaBR("14155552671"), null, "EUA não entra");
    assert.equal(chaveFrouxaBR("553133334444"), "br:553133334444", "fixo de 8 dígitos passa");
    assert.equal(chaveFrouxaBR("214253119883399"), null, "número de @lid não é telefone");
  });
});

describe("nomeUtilizavel", () => {
  test("recusa o que não é nome", () => {
    for (const lixo of ["", "   ", "+55 31 99871-8555", "5531998718555", "Grupo", "Canal", "contato", "x".repeat(61)]) {
      assert.equal(nomeUtilizavel(lixo), null, `deveria recusar: ${JSON.stringify(lixo)}`);
    }
  });

  test("aceita nome de verdade e normaliza espaço", () => {
    assert.equal(nomeUtilizavel("  Maria   Silva "), "Maria Silva");
    assert.equal(nomeUtilizavel("Júnio"), "Júnio");
    assert.equal(nomeUtilizavel("Loja 24h"), "Loja 24h");
  });
});

describe("Agenda — o bug que motivou tudo isto", () => {
  test("REGRA DE OURO: contato chega ANTES da conversa existir e o nome não se perde", () => {
    const a = new Agenda();
    a.registrar({ id: PN, name: "Maria Silva" });
    // A conversa só nasce depois. A consulta é que traz o nome.
    assert.equal(a.nomeDe(PN), "Maria Silva");
  });

  test("contato identificado por @lid resolve a conversa em @s.whatsapp.net", () => {
    const a = new Agenda();
    a.registrar({ id: LID, lid: LID, phoneNumber: PN, name: "João Pedro" });
    assert.equal(a.nomeDe(LID), "João Pedro");
    assert.equal(a.nomeDe(PN), "João Pedro", "era exatamente aqui que o nome sumia");
  });

  test("vínculo aprendido depois também resolve", () => {
    const a = new Agenda();
    a.registrar({ id: LID, name: "Ana" });
    assert.equal(a.nomeDe(PN), null, "sem vínculo, não inventa");
    a.vincular(PN, LID);
    assert.equal(a.nomeDe(PN), "Ana");
  });

  test("nono dígito: salvo com 9, conversa sem 9 — e o contrário", () => {
    const a = new Agenda();
    a.registrar({ id: PN, name: "Carlos" });
    assert.equal(a.nomeDe(PN_SEM_9), "Carlos");

    const b = new Agenda();
    b.registrar({ id: PN_SEM_9, name: "Carlos" });
    assert.equal(b.nomeDe(PN), "Carlos");
  });
});

describe("Agenda — qual nome ganha", () => {
  test("o nome da SUA agenda ganha do nome de perfil", () => {
    const a = new Agenda();
    a.registrar({ id: PN, notify: "🔥 PROMOÇÕES TOP 🔥" });
    assert.equal(a.nomeDe(PN), "🔥 PROMOÇÕES TOP 🔥");
    a.registrar({ id: PN, name: "Fornecedor Tintas" });
    assert.equal(a.nomeDe(PN), "Fornecedor Tintas");
  });

  test("perfil NÃO derruba o nome da agenda depois", () => {
    const a = new Agenda();
    a.registrar({ id: PN, name: "Fornecedor Tintas" });
    a.registrar({ id: PN, notify: "🔥 PROMOÇÕES TOP 🔥" });
    assert.equal(a.nomeDe(PN), "Fornecedor Tintas");
  });

  test("renomear na agenda corrige o que já estava gravado", () => {
    const a = new Agenda();
    a.registrar({ id: PN, name: "Cliente novo" });
    a.registrar({ id: PN, name: "Cliente novo - Padaria" });
    assert.equal(a.nomeDe(PN), "Cliente novo - Padaria");
  });

  test("nome verificado fica entre os dois", () => {
    const a = new Agenda();
    a.registrar({ id: PN, notify: "zap da loja" });
    a.registrar({ id: PN, verifiedName: "Padaria Central LTDA" });
    assert.equal(a.nomeDe(PN), "Padaria Central LTDA");
    a.registrar({ id: PN, name: "Padaria do Zé" });
    assert.equal(a.nomeDe(PN), "Padaria do Zé");
  });

  test("contato sem nenhum nome não polui a agenda", () => {
    const a = new Agenda();
    assert.equal(a.registrar({ id: PN }), false);
    assert.equal(a.registrar({ id: PN, name: "+5531998718555" }), false, "telefone não é nome");
    assert.equal(a.tamanho, 0);
    assert.equal(a.nomeDe(PN), null);
  });

  test("registrar devolve se mudou algo (é o gatilho de salvar em disco)", () => {
    const a = new Agenda();
    assert.equal(a.registrar({ id: PN, name: "Ana" }), true);
    assert.equal(a.registrar({ id: PN, name: "Ana" }), false, "repetido não suja o disco");
  });
});

describe("Agenda — contagem por fonte", () => {
  test("o total engana; a contagem por fonte é que responde", () => {
    const a = new Agenda();
    // Cenário real: o replay do histórico encheu a agenda de pushName, e
    // nenhum nome salvo por você chegou. O total diz 2; o que importa diz 0.
    a.registrarNome("5511900000001@s.whatsapp.net", "Ze do Zap", "perfil");
    a.registrarNome("5511900000002@s.whatsapp.net", "Loja XYZ", "perfil");
    assert.equal(a.tamanho > 0, true);
    assert.equal(a.tamanhoPorFonte("agenda"), 0, "era isto que o guarda tinha que medir");

    a.registrar({ id: PN, name: "Maria Silva" });
    assert.equal(a.tamanhoPorFonte("agenda"), 2, "grava na chave exata e na frouxa");
  });

  test("nome de perfil promovido a nome de agenda muda a contagem", () => {
    const a = new Agenda();
    a.registrarNome(PN, "zap da loja", "perfil");
    assert.equal(a.tamanhoPorFonte("agenda"), 0);
    a.registrar({ id: PN, name: "Padaria do Zé" });
    assert.equal(a.tamanhoPorFonte("agenda") > 0, true);
    assert.equal(a.tamanhoPorFonte("perfil"), 0, "não fica contado nas duas");
  });
});

describe("Agenda — não inventa vínculo", () => {
  test("dois @lid diferentes continuam pessoas diferentes", () => {
    const a = new Agenda();
    a.registrar({ id: "111@lid", name: "Pessoa A" });
    assert.equal(a.nomeDe("222@lid"), null);
  });

  test("número de @lid nunca vira telefone por semelhança", () => {
    const a = new Agenda();
    a.registrar({ id: "5531998718555@lid", name: "Fantasma" });
    assert.equal(a.nomeDe(PN), null, "@lid e telefone com os mesmos dígitos NÃO são a mesma pessoa");
  });

  test("grupo nunca entra na agenda", () => {
    const a = new Agenda();
    a.registrar({ id: "12036304@g.us", name: "Obra Centro" });
    assert.equal(a.tamanho, 0);
    assert.equal(a.nomeDe("12036304@g.us"), null);
  });
});

describe("Agenda — sobrevive ao restart", () => {
  test("ida e volta pelo JSON preserva nomes e vínculos", () => {
    const a = new Agenda();
    a.registrar({ id: LID, lid: LID, phoneNumber: PN, name: "João Pedro" });
    a.registrar({ id: "5511987654321@s.whatsapp.net", notify: "Zé" });

    const b = Agenda.deJSON(JSON.parse(JSON.stringify(a.paraJSON())));
    assert.equal(b.nomeDe(LID), "João Pedro");
    assert.equal(b.nomeDe(PN), "João Pedro", "o vínculo @lid ↔ telefone também tem que voltar");
    assert.equal(b.nomeDe("5511987654321@s.whatsapp.net"), "Zé");
  });

  test("vínculo aprendido por evento sobrevive sozinho ao disco", () => {
    // Aqui o nome está gravado SÓ na chave do @lid. Quem faz a conversa em
    // @s.whatsapp.net achar esse nome é o vínculo — então este teste falha se
    // o vínculo não for gravado no disco, coisa que o teste acima não pegava
    // (lá o nome estava gravado nas duas chaves de qualquer jeito).
    const a = new Agenda();
    a.registrar({ id: LID, name: "João Pedro" });
    a.vincular(PN, LID); // veio depois, por lid-mapping.update
    assert.equal(a.nomeDe(PN), "João Pedro");

    const b = Agenda.deJSON(JSON.parse(JSON.stringify(a.paraJSON())));
    assert.equal(b.nomeDe(PN), "João Pedro", "o vínculo tem que voltar do disco");
  });

  test("prioridade das fontes sobrevive ao disco", () => {
    const a = new Agenda();
    a.registrar({ id: PN, name: "Fornecedor Tintas" });
    const b = Agenda.deJSON(JSON.parse(JSON.stringify(a.paraJSON())));
    b.registrar({ id: PN, notify: "🔥 PROMOÇÕES 🔥" });
    assert.equal(b.nomeDe(PN), "Fornecedor Tintas", "senão o restart rebaixa o nome bom");
  });

  test("arquivo corrompido não derruba o app", () => {
    for (const lixo of [null, undefined, 42, "texto", {}, { nomes: "isso não é lista" }]) {
      const a = Agenda.deJSON(lixo);
      assert.equal(a.tamanho, 0);
      assert.equal(a.nomeDe(PN), null);
    }
  });
});
