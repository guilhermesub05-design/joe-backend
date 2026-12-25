import { test } from "node:test";
import assert from "node:assert/strict";
import {
  dadosDaRua, fichaDoCnpj, lerCoordenadas, lerEndereco, lerOuvido, mimeDoAudio, nomeProprio, textoDoEndereco, tituloPt,
} from "./prospeccao-regras.ts";

const CNPJ = "11222333000181"; // dígitos verificadores certos

test("o texto da Receita (em maiúsculas) vira nome de gente: preposições minúsculas, siglas da empresa maiúsculas", () => {
  assert.equal(tituloPt("AVENIDA PRESIDENTE KENNEDY"), "Avenida Presidente Kennedy");
  assert.equal(tituloPt("PADARIA DO ZE  LTDA"), "Padaria do Ze LTDA");
  assert.equal(tituloPt("  "), null);
});

test("a ficha do CNPJ: o tipo de logradouro na frente, CEP e telefone formatados, e-mail minúsculo, S/N", () => {
  const f = fichaDoCnpj(CNPJ, {
    razao_social: "PAO DOURADO COMERCIO DE ALIMENTOS LTDA", nome_fantasia: "PAO DOURADO",
    descricao_situacao_cadastral: "ATIVA", data_inicio_atividade: "2015-03-02", cnae_fiscal_descricao: "Padaria e confeitaria com predominância de revenda",
    descricao_tipo_de_logradouro: "RUA", logradouro: "DOS GUAJAJARAS", numero: "SN", complemento: "LOJA 2", bairro: "CENTRO",
    municipio: "BELO HORIZONTE", uf: "MG", cep: "30180100", ddd_telefone_1: "3133334444", email: "CONTATO@PAODOURADO.COM.BR",
  });
  assert.ok(f);
  assert.equal(f.cnpj_formatado, "11.222.333/0001-81");
  assert.equal(f.nome_fantasia, "Pao Dourado");
  assert.equal(f.razao_social, "PAO DOURADO COMERCIO DE ALIMENTOS LTDA");
  assert.deepEqual(f.endereco, { cep: "30180-100", logradouro: "Rua dos Guajajaras", numero: "S/N", complemento: "Loja 2", bairro: "Centro", cidade: "Belo Horizonte", uf: "MG" });
  assert.equal(f.telefone, "(31) 3333-4444");
  assert.equal(f.email, "contato@paodourado.com.br");
  assert.equal(f.ativa, true);
  assert.equal(f.endereco_texto, "Rua dos Guajajaras, S/N - Loja 2 — Centro, Belo Horizonte/MG · CEP 30180-100");
  // O logradouro que já começa pelo tipo não repete; sem razão social não é ficha.
  assert.equal(fichaDoCnpj(CNPJ, { razao_social: "X", descricao_tipo_de_logradouro: "AVENIDA", logradouro: "AVENIDA AFONSO PENA" })?.endereco?.logradouro, "Avenida Afonso Pena");
  assert.equal(fichaDoCnpj(CNPJ, { nome_fantasia: "Sem razão" }), null);
  assert.equal(fichaDoCnpj(CNPJ, { razao_social: "Y", descricao_situacao_cadastral: "BAIXADA" })?.ativa, false);
});

test("o endereço da tela: textos curtos, CEP só com 8 algarismos, UF de duas letras; tudo vazio é null", () => {
  assert.deepEqual(lerEndereco({ cep: "01311-902", logradouro: " Avenida  Paulista ", numero: 1374, uf: "sp", cidade: "São Paulo" }),
    { cep: "01311-902", logradouro: "Avenida Paulista", numero: "1374", complemento: null, bairro: null, cidade: "São Paulo", uf: "SP" });
  assert.equal(lerEndereco({ cep: "123", uf: "São Paulo" }), null);
  assert.equal(lerEndereco("Rua X"), null);
  assert.equal(textoDoEndereco({ cidade: "Contagem", uf: "MG" }), "Contagem/MG");
});

test("o ponto no mapa: os dois ou nenhum, dentro do globo, e (0, 0) não é lugar", () => {
  assert.deepEqual(lerCoordenadas("-19,9191234567", -43.93), { ok: true, latitude: -19.9191235, longitude: -43.93 });
  assert.deepEqual(lerCoordenadas(null, ""), { ok: true, latitude: null, longitude: null });
  for (const [a, b] of [[91, 0], [10, 181], [0, 0], [-19.9, null], ["abc", 1]]) assert.equal(lerCoordenadas(a, b).ok, false, `${a},${b}`);
});

test("os campos da rua no lead: só as chaves presentes; vazio apaga; CNPJ, ponto e lugar inválidos recusam", () => {
  assert.deepEqual(dadosDaRua({ nome: "x" }), { ok: true, campos: {} });
  const r = dadosDaRua({ cnpj: "11.222.333/0001-81", razao_social: "PAO DOURADO LTDA", endereco: { cidade: "BH", uf: "mg" }, latitude: -19.92, longitude: -43.94, place_id: "ChIJ_padaria-123" });
  assert.deepEqual(r, { ok: true, campos: { cnpj: CNPJ, razaoSocial: "PAO DOURADO LTDA", endereco: { cep: null, logradouro: null, numero: null, complemento: null, bairro: null, cidade: "BH", uf: "MG" }, latitude: -19.92, longitude: -43.94, placeId: "ChIJ_padaria-123" } });
  assert.deepEqual(dadosDaRua({ cnpj: "", endereco: null, place_id: "" }), { ok: true, campos: { cnpj: null, endereco: null, placeId: null } });
  assert.equal(dadosDaRua({ cnpj: "11.222.333/0001-82" }).ok, false);
  assert.equal(dadosDaRua({ latitude: 200, longitude: 1 }).ok, false);
  assert.equal(dadosDaRua({ place_id: "<script>" }).ok, false);
  assert.equal(dadosDaRua({ endereco: "Rua X" }).ok, false);
});

test("o ouvido do JOE: o nome próprio limpo, o cargo com maiúscula, JSON até entre crases; sem nome, null", () => {
  assert.deepEqual(lerOuvido('```json\n{"transcricao":"É o Carlos, ele é o gerente.","nome":"é o carlos","cargo":"GERENTE"}\n```'),
    { transcricao: "É o Carlos, ele é o gerente.", nome: "Carlos", cargo: "Gerente" });
  assert.equal(nomeProprio("dona maria da silva."), "Dona Maria da Silva");
  assert.equal(nomeProprio("o nome dele é João Pedro"), "João Pedro");
  assert.equal(nomeProprio(" ... "), null);
  assert.deepEqual(lerOuvido("sem json"), { transcricao: "", nome: null, cargo: null });
});

test("o tipo do áudio gravado: sem os parâmetros, só os da lista", () => {
  assert.equal(mimeDoAudio("audio/webm;codecs=opus"), "audio/webm");
  assert.equal(mimeDoAudio("audio/x-wav"), "audio/wav");
  assert.equal(mimeDoAudio("video/mp4"), null);
  assert.equal(mimeDoAudio(undefined), null);
});
