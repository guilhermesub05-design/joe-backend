import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizarDominio, problemaDoDominio, registrosDoDominio, zonaProvavel, nomeCurto, avaliarDns, proximaSituacao,
  classificarHost, ipInterno, valorDoTxt, lerConfig, lerRepassador, type ConfigDoDominio,
} from "./dominio-regras.ts";

const CFG: ConfigDoDominio = { neutro: "portaldaempresa.com.br", alvo: "clientes.portaldaempresa.com.br" };
const ALVO = CFG.alvo!;

test("o domínio colado de qualquer jeito vira o domínio limpo (e o acento, punycode)", () => {
  assert.equal(normalizarDominio("https://CRM.TexasBBQ.com.br/login?x=1"), "crm.texasbbq.com.br");
  assert.equal(normalizarDominio("  crm.texasbbq.com.br.  "), "crm.texasbbq.com.br");
  assert.equal(normalizarDominio("crm.texasbbq.com.br:443"), "crm.texasbbq.com.br");
  assert.equal(normalizarDominio("portal.café.com.br"), "portal.xn--caf-dma.com.br");
  assert.equal(normalizarDominio(""), "");
});

test("o que não serve como domínio, com o motivo (o do JOE e o neutro são do portal)", () => {
  const res = ["joeapp.com.br", CFG.neutro!];
  assert.equal(problemaDoDominio("crm.texasbbq.com.br", res), null);
  assert.equal(problemaDoDominio("texasbbq.com", res), null);
  assert.match(problemaDoDominio("", res)!, /Digite/);
  assert.match(problemaDoDominio("192.168.0.10", res)!, /IP/);
  assert.match(problemaDoDominio("intranet", res)!, /fim do domínio/);
  assert.match(problemaDoDominio("crm.joeapp.com.br", res)!, /próprio portal/);
  assert.match(problemaDoDominio("texas.portaldaempresa.com.br", res)!, /próprio portal/);
  assert.match(problemaDoDominio("crm.empresa.local", res)!, /não existe na internet/);
  assert.match(problemaDoDominio("crm_x.empresa.com", res)!, /letras, números/);
  assert.match(problemaDoDominio(`${"a".repeat(60)}.com.br`, res)!, /64 caracteres/);
  assert.match(problemaDoDominio("crm.empresa.c0m", res)!, /fim do domínio/);
});

test("a configuração: sem o domínio neutro, nada liga; o alvo do CNAME é clientes.<neutro>", () => {
  assert.deepEqual(lerConfig({}), { neutro: null, alvo: null });
  assert.deepEqual(lerConfig({ MARCA_DOMINIO_BASE: "joeapp.com.br" }), { neutro: null, alvo: null });
  assert.deepEqual(lerConfig({ MARCA_DOMINIO_BASE: "https://PortalDaEmpresa.com.br/" }), CFG);
  assert.deepEqual(lerConfig({ MARCA_DOMINIO_BASE: "portaldaempresa.com.br", MARCA_DOMINIO_ALVO: "entrada.portaldaempresa.com.br" }), { neutro: "portaldaempresa.com.br", alvo: "entrada.portaldaempresa.com.br" });
  assert.equal(lerConfig({ MARCA_DOMINIO_BASE: "portaldaempresa.com.br", MARCA_DOMINIO_ALVO: "outro-site.com" }).alvo, ALVO);
});

test("os registros que a empresa cria, com o nome curto que o painel do domínio pede", () => {
  assert.equal(zonaProvavel("crm.texasbbq.com.br"), "texasbbq.com.br");
  assert.equal(zonaProvavel("crm.abc.io"), "abc.io");
  assert.equal(zonaProvavel("texasbbq.com"), "texasbbq.com");
  assert.equal(nomeCurto("texasbbq.com", "texasbbq.com"), "@");
  assert.deepEqual(registrosDoDominio("crm.texasbbq.com.br", "abc123", ALVO), [
    { tipo: "TXT", nome: "_joe-verificacao.crm.texasbbq.com.br", curto: "_joe-verificacao.crm", valor: "joe-verificacao=abc123" },
    { tipo: "CNAME", nome: "crm.texasbbq.com.br", curto: "crm", valor: ALVO },
  ]);
});

test("o DNS lido: dono pelo TXT, apontando pelo CNAME ou pelos mesmos IPs do alvo", () => {
  const ips = ["104.21.5.9", "172.67.1.2"];
  const ok = avaliarDns({ txt: [["joe-verificacao=", "abc123"]], cname: ["Clientes.PortalDaEmpresa.com.br."], a: null, aDoAlvo: ips }, "abc123", ALVO);
  assert.deepEqual([ok.dono, ok.aponta], [true, true]);
  const peloIp = avaliarDns({ txt: [[valorDoTxt("abc123")]], cname: null, a: ["172.67.1.2"], aDoAlvo: ips }, "abc123", ALVO);
  assert.equal(peloIp.aponta, true);
  const semTxt = avaliarDns({ txt: [["outra-coisa"]], cname: [ALVO], a: null, aDoAlvo: ips }, "abc123", ALVO);
  assert.equal(semTxt.dono, false);
  assert.match(semTxt.motivo, /TXT/);
  const errado = avaliarDns({ txt: [[valorDoTxt("abc123")]], cname: ["joeapp.com.br"], a: ["198.51.100.7"], aDoAlvo: ips }, "abc123", ALVO);
  assert.equal(errado.aponta, false);
  assert.match(errado.motivo, /aponta para joeapp\.com\.br, mas precisa apontar para clientes\.portaldaempresa\.com\.br/);
  assert.match(avaliarDns({ txt: null, cname: null, a: null, aDoAlvo: ips }, "abc123", ALVO).motivo, /2 registros/);
});

test("a situação: no ar só com o TXT certo e a prova HTTPS; sem o TXT, nunca", () => {
  const dono = { dono: true, aponta: true, motivo: "" };
  assert.equal(proximaSituacao(dono, true), "ativo");
  assert.equal(proximaSituacao(dono, false), "dns_ok");
  assert.equal(proximaSituacao({ dono: true, aponta: false, motivo: "" }, true), "ativo");
  assert.equal(proximaSituacao({ dono: false, aponta: true, motivo: "" }, true), "pendente");
});

test("de onde veio o pedido: o JOE, o domínio neutro, o subdomínio de uma empresa ou um domínio de fora", () => {
  assert.deepEqual(classificarHost("joeapp.com.br", CFG), { tipo: "joe" });
  assert.deepEqual(classificarHost("texas.joeapp.com.br", CFG), { tipo: "joe" });
  assert.deepEqual(classificarHost("portaldaempresa.com.br", CFG), { tipo: "neutro" });
  assert.deepEqual(classificarHost("WWW.portaldaempresa.com.br", CFG), { tipo: "neutro" });
  assert.deepEqual(classificarHost(ALVO, CFG), { tipo: "neutro" });
  assert.deepEqual(classificarHost("texas-bbq.portaldaempresa.com.br", CFG), { tipo: "subdominio", endereco: "texas-bbq" });
  assert.deepEqual(classificarHost("api.portaldaempresa.com.br", CFG), { tipo: "neutro" });
  assert.deepEqual(classificarHost("a.b.portaldaempresa.com.br", CFG), { tipo: "neutro" });
  assert.deepEqual(classificarHost("crm.texasbbq.com.br:8098", CFG), { tipo: "dominio", dominio: "crm.texasbbq.com.br" });
  assert.deepEqual(classificarHost("texas-bbq.portaldaempresa.com.br", { neutro: null, alvo: null }), { tipo: "dominio", dominio: "texas-bbq.portaldaempresa.com.br" });
  assert.deepEqual(classificarHost("localhost:8080", CFG), { tipo: "outro" });
  assert.deepEqual(classificarHost("127.0.0.1:8098", CFG), { tipo: "outro" });
  assert.deepEqual(classificarHost(undefined, CFG), { tipo: "outro" });
});

test("o repassador: só com o segredo certo vale o endereço original e o IP de quem pediu", () => {
  const S = "segredo-do-repassador-123456";
  assert.deepEqual(lerRepassador({ proxy: S, host: "Crm.TexasBBQ.com.br", ip: "200.150.10.20" }, S), { host: "crm.texasbbq.com.br", ip: "200.150.10.20" });
  assert.equal(lerRepassador({ proxy: "errado", host: "crm.texasbbq.com.br" }, S), null);
  assert.equal(lerRepassador({ proxy: S, host: "crm.texasbbq.com.br" }, undefined), null);
  assert.equal(lerRepassador({ proxy: "curto", host: "x.com" }, "curto"), null, "segredo curto não vale");
  assert.equal(lerRepassador({ proxy: S, host: "evil.com\r\nX: 1" }, S), null);
  assert.deepEqual(lerRepassador({ proxy: S, host: "texas.portaldaempresa.com.br", ip: "nada<script>" }, S), { host: "texas.portaldaempresa.com.br", ip: null });
});

test("a prova HTTPS não vai para a rede interna", () => {
  for (const ip of ["10.0.0.5", "127.0.0.1", "192.168.1.1", "172.20.0.1", "169.254.169.254", "100.64.0.1", "::1", "fd00::1", "x"]) assert.equal(ipInterno(ip), true, ip);
  for (const ip of ["203.0.113.10", "8.8.8.8", "172.32.0.1"]) assert.equal(ipInterno(ip), false, ip);
});
