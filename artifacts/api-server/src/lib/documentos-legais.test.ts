import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DOCUMENTOS, lerDadosLegais, validarDadosLegais, dadosParaOPublico, precisaAceitar } from "./documentos-legais.ts";

const CNPJ = "11.222.333/0001-81";

describe("os dados da empresa nos documentos legais", () => {
  test("o que o Master Admin digita: válido grava limpo; vazio apaga", () => {
    const r = validarDadosLegais({ razao_social: "  JOE   Tecnologia Ltda ", cnpj: CNPJ, email: "Privacidade@JoeApp.com.br", cidade: "Belo Horizonte", uf: "mg", endereco: "Rua A, 10" });
    assert.deepEqual(r, { ok: true, dados: { razaoSocial: "JOE Tecnologia Ltda", cnpj: "11222333000181", email: "privacidade@joeapp.com.br", cidade: "Belo Horizonte", uf: "MG", endereco: "Rua A, 10" } });
    assert.deepEqual(validarDadosLegais({}), { ok: true, dados: { razaoSocial: null, cnpj: null, email: null, cidade: null, uf: null, endereco: null } });
  });
  test("o que está errado volta com o motivo", () => {
    const erro = (b: Record<string, unknown>) => { const r = validarDadosLegais(b); return r.ok ? null : r.erro; };
    assert.match(erro({ cnpj: "11.222.333/0001-82" }) ?? "", /CNPJ não confere/);
    assert.match(erro({ cnpj: "11111111111111" }) ?? "", /CNPJ não confere/);
    assert.match(erro({ email: "nao-e-email" }) ?? "", /não parece um e-mail/);
    assert.match(erro({ uf: "XX" }) ?? "", /UF\) não existe/);
    assert.match(erro({ cidade: "Belo Horizonte" }) ?? "", /estado \(UF\)/);
    assert.match(erro({ razao_social: "AB" }) ?? "", /curta demais/);
    assert.match(erro({ razao_social: "x".repeat(170) }) ?? "", /160 letras/);
  });
  test("o que está gravado é relido com desconfiança", () => {
    assert.deepEqual(lerDadosLegais({ razaoSocial: "<b>X</b> Ltda", cnpj: "123", email: "x", uf: "zz", cidade: " BH ", extra: 1 }),
      { razaoSocial: "<b>X</b> Ltda", cnpj: null, email: null, cidade: "BH", uf: null, endereco: null });
    assert.deepEqual(lerDadosLegais(null).cnpj, null);
  });
  test("para as páginas: o CNPJ formatado, o foro e se está completo", () => {
    const d = lerDadosLegais({ razaoSocial: "JOE Tecnologia Ltda", cnpj: "11222333000181", email: "dpo@joe.com.br", cidade: "Belo Horizonte", uf: "MG" });
    const p = dadosParaOPublico(d);
    assert.equal(p.cnpj, CNPJ);
    assert.equal(p.foro, "Belo Horizonte/MG");
    assert.equal(p.completo, true);
    assert.equal(p.versao, DOCUMENTOS.versao);
    assert.equal(dadosParaOPublico(lerDadosLegais({})).completo, false);
  });
});

describe("quem precisa aceitar os termos", () => {
  test("o diretor, enquanto a versão aceita não for a atual; nunca na demonstração nem os outros papéis", () => {
    assert.equal(precisaAceitar({ papel: "diretor", versaoAceita: null, demonstracao: false }), true);
    assert.equal(precisaAceitar({ papel: "diretor", versaoAceita: "2020-01-01", demonstracao: false }), true);
    assert.equal(precisaAceitar({ papel: "diretor", versaoAceita: DOCUMENTOS.versao, demonstracao: false }), false);
    assert.equal(precisaAceitar({ papel: "diretor", versaoAceita: null, demonstracao: true }), false);
    for (const papel of ["admin", "gestor", "vendedor", "financeiro"]) assert.equal(precisaAceitar({ papel, versaoAceita: null, demonstracao: false }), false, papel);
  });
});
