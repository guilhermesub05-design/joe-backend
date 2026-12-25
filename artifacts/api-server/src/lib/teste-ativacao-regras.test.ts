import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  DIAS_DOS_LEMBRETES, situacaoDoLembrete, diaDoTeste, numeroDoWhatsapp, ativacaoDoTeste, lembreteDoDia, type Sinais,
} from "./teste-ativacao-regras.ts";

const H = 3_600_000, D = 24 * H;
const inicio = new Date("2026-10-19T12:00:00Z");
const em = (ms: number) => new Date(inicio.getTime() + ms);
const vazio: Sinais = { vendedores: 0, pessoas: 1, clientes: 0, negocios: 0, metaDefinida: false, whatsapp: false, ultimoAcesso: inicio };

describe("quando cada dica fica devida", () => {
  test("a do 1º dia logo no cadastro; a do 3º dia dois dias depois; cada uma vale 36 horas", () => {
    assert.deepEqual(DIAS_DOS_LEMBRETES, [1, 3, 7, 12]);
    assert.equal(situacaoDoLembrete(1, inicio, em(5 * 60_000)), "agora");
    assert.equal(situacaoDoLembrete(3, inicio, em(D)), "cedo");
    assert.equal(situacaoDoLembrete(3, inicio, em(2 * D + H)), "agora");
    assert.equal(situacaoDoLembrete(3, inicio, em(2 * D + 37 * H)), "passou", "um aviso atrasado demais não vai mais");
    assert.equal(situacaoDoLembrete(12, inicio, em(11 * D)), "agora");
  });
  test("o dia do teste começa em 1", () => {
    assert.deepEqual([diaDoTeste(inicio, em(H)), diaDoTeste(inicio, em(D + H)), diaDoTeste(inicio, em(13 * D + H))], [1, 2, 14]);
  });
  test("o número do WhatsApp: com DDD vira 55…; o que não parece celular, null", () => {
    assert.equal(numeroDoWhatsapp("(11) 91234-5678"), "5511912345678");
    assert.equal(numeroDoWhatsapp("+55 31 99172-7502"), "5531991727502");
    assert.equal(numeroDoWhatsapp("011 91234-5678"), "5511912345678");
    for (const ruim of ["", "123", null, "abc", "+1 415 555 0100"]) assert.equal(numeroDoWhatsapp(ruim), null, String(ruim));
  });
});

describe("a ativação de quem está testando", () => {
  test("nada feito no 3º dia: parado; o que falta vem na ordem do que mais rende", () => {
    const a = ativacaoDoTeste(vazio, inicio, em(2 * D + H));
    assert.equal(a.nivel, "parado");
    assert.deepEqual(a.passos.map((p) => p.chave), ["base", "whatsapp", "equipe", "convite", "meta"]);
    assert.equal(a.feitos, 0);
  });
  test("3 dias sem entrar também é parado, mesmo tendo começado", () => {
    const a = ativacaoDoTeste({ ...vazio, negocios: 4, ultimoAcesso: em(D) }, inicio, em(4 * D + H));
    assert.equal(a.nivel, "parado");
    assert.equal(a.diasSemEntrar, 3);
  });
  test("começou: fez algo; ativo: fez tudo (ou quase)", () => {
    assert.equal(ativacaoDoTeste({ ...vazio, negocios: 2 }, inicio, em(H)).nivel, "comecando");
    const quase = { ...vazio, negocios: 2, vendedores: 1, pessoas: 3, metaDefinida: true, whatsapp: false };
    assert.equal(ativacaoDoTeste(quase, inicio, em(H)).nivel, "ativo");
  });
  test("plano sem WhatsApp: o passo nem conta", () => {
    assert.equal(ativacaoDoTeste({ ...vazio, whatsapp: null }, inicio, em(H)).total, 4);
  });
});

describe("o que cada dica diz", () => {
  const base = { nome: "Paula Souza", empresa: "Padaria Aurora", fim: em(14 * D), linkApp: "https://joeapp.com.br/app", linkPlanos: "https://joeapp.com.br/app/planos", linkSair: "https://joeapp.com.br/api/publico/dicas/sair?t=abc" };
  test("1º dia: boas-vindas com os 3 primeiros passos, a data do fim e o link de sair", () => {
    const l = lembreteDoDia(1, { ...base, agora: em(H), sinais: vazio, ativacao: ativacaoDoTeste(vazio, inicio, em(H)) });
    assert.match(l.assunto, /Bem-vindo ao JOE, Paula/);
    assert.match(l.texto, /1\. Importe seus clientes/);
    assert.match(l.texto, /02\/11\/2026/);
    assert.match(l.html, /Não quero mais receber estas dicas do teste/);
    assert.match(l.whatsapp, /Para não receber mais: https:\/\/joeapp\.com\.br\/api\/publico\/dicas\/sair\?t=abc/);
  });
  test("3º dia: o que falta; ou, com tudo feito, a dica do Copilot", () => {
    const falta = lembreteDoDia(3, { ...base, agora: em(2 * D), sinais: vazio, ativacao: ativacaoDoTeste(vazio, inicio, em(2 * D)) });
    assert.match(falta.assunto, /faltam 5 passos/);
    const pronto = { ...vazio, negocios: 2, vendedores: 1, pessoas: 3, metaDefinida: true, whatsapp: true };
    assert.match(lembreteDoDia(3, { ...base, agora: em(2 * D), sinais: pronto, ativacao: ativacaoDoTeste(pronto, inicio, em(2 * D)) }).assunto, /pronto: agora é usar o Copilot/);
  });
  test("7º dia: os números da empresa; 12º dia: quantos dias faltam e o que acontece no fim", () => {
    const s = { ...vazio, negocios: 12, clientes: 30, pessoas: 4 };
    assert.match(lembreteDoDia(7, { ...base, agora: em(6 * D), sinais: s, ativacao: ativacaoDoTeste(s, inicio, em(6 * D)) }).texto, /12 negócios no funil, 30 clientes e 4 pessoas/);
    const l12 = lembreteDoDia(12, { ...base, agora: em(11 * D), sinais: s, ativacao: ativacaoDoTeste(s, inicio, em(11 * D)) });
    assert.match(l12.assunto, /Faltam 3 dias/);
    assert.match(l12.texto, /volta ao Gratuito nesse dia — os seus dados continuam lá/);
  });
  test("sem link de sair, nada de rodapé de sair", () => {
    const l = lembreteDoDia(1, { ...base, linkSair: null, agora: em(H), sinais: vazio, ativacao: ativacaoDoTeste(vazio, inicio, em(H)) });
    assert.doesNotMatch(l.texto + l.html + l.whatsapp, /não receber mais|Não quero mais/i);
  });
});
