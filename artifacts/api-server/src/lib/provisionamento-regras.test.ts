import { test } from "node:test";
import assert from "node:assert/strict";
import {
  aplicarLimites, cnpjValido, descreverSobMedida, formatarCnpj, lerLimites, lerRecursosSobMedida, lerRespostaDoCnpj,
  normalizarSubdominio, problemaDoSubdominio, recursoComSobMedida, temSobMedida, validarProvisionamento,
} from "./provisionamento-regras.ts";
import { COTAS } from "./plano-regras.ts";

test("CNPJ: os dígitos verificadores de verdade", () => {
  assert.equal(cnpjValido("11.222.333/0001-81"), true);
  assert.equal(cnpjValido("11222333000181"), true);
  assert.equal(cnpjValido("11.222.333/0001-82"), false, "último dígito errado");
  assert.equal(cnpjValido("11111111111111"), false, "todos iguais passam na conta, mas não existem");
  assert.equal(cnpjValido("1122233300018"), false, "13 dígitos");
  assert.equal(cnpjValido(""), false);
  assert.equal(formatarCnpj("11222333000181"), "11.222.333/0001-81");
});

test("o endereço reservado: do nome digitado para um subdomínio que serve", () => {
  assert.equal(normalizarSubdominio("Acme Distribuidora Ltda."), "acme-distribuidora-ltda");
  assert.equal(normalizarSubdominio("  Ação & Cia  "), "acao-cia");
  assert.equal(normalizarSubdominio("---x---"), "x");
  assert.equal(problemaDoSubdominio("acme"), null);
  assert.match(problemaDoSubdominio("ab")!, /pelo menos 3/);
  assert.match(problemaDoSubdominio("app")!, /do próprio JOE/);
  assert.match(problemaDoSubdominio("master-admin")!, /do próprio JOE/);
  assert.match(problemaDoSubdominio("a--b")!, /dois hífens/);
  assert.match(problemaDoSubdominio("-acme")!, /hífen/);
});

test("limites sob medida: só números inteiros de 0 a 100 mil, ou ilimitado", () => {
  assert.deepEqual(lerLimites({ vendedores: 40, reunioes: null, propostas: "25", outra: 3 }), { vendedores: 40, reunioes: null, propostas: 25 });
  assert.deepEqual(lerLimites({ vendedores: -1, reunioes: 2.5, propostas: "dez" }), {});
  assert.deepEqual(lerLimites(null), {});
  assert.deepEqual(lerLimites([1, 2]), {});
  // O que não foi marcado segue o plano; o marcado vale por cima, inclusive "ilimitado".
  assert.deepEqual(aplicarLimites(COTAS.standard, { vendedores: 40 }), { ...COTAS.standard, vendedores: 40 });
  assert.deepEqual(aplicarLimites(COTAS.free, { reunioes: null }), { ...COTAS.free, reunioes: null });
  assert.deepEqual(aplicarLimites(COTAS.pro, {}), COTAS.pro);
});

test("funcionalidades sob medida: liberar ou bloquear, e o resto segue o plano", () => {
  assert.deepEqual(lerRecursosSobMedida({ copilot: false, whatsapp: true, inventada: true, chat: "sim" }), { copilot: false, whatsapp: true });
  assert.equal(recursoComSobMedida(true, false), false, "o Pro tem Copilot, a empresa bloqueou");
  assert.equal(recursoComSobMedida(false, true), true, "o Gratuito não tem WhatsApp, a empresa ganhou");
  assert.equal(recursoComSobMedida(true, undefined), true);
  assert.equal(recursoComSobMedida(false, undefined), false);
  assert.equal(temSobMedida({}, {}), false);
  assert.equal(temSobMedida({ vendedores: 5 }, {}), true);
  assert.match(descreverSobMedida({ vendedores: 40, reunioes: null }, { copilot: false }), /Vendedores na Equipe: 40 · Reuniões analisadas pelo Copilot por mês: ilimitado · JOE Copilot: bloqueado/);
});

const pedidoBom = {
  nome: "Acme Distribuidora", razao_social: "ACME DISTRIBUIDORA LTDA", cnpj: "11.222.333/0001-81", subdominio: "Acme",
  dono: { nome: "Roberto Nunes", email: " Roberto@Acme.com.br " }, enviar_convite: true,
  plano: "pro", limites: { vendedores: 40 }, recursos: { copilot: false }, demo: true, obs: "Cliente VIP",
};

test("o pedido bom sai normalizado", () => {
  const r = validarProvisionamento(pedidoBom);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual(r.pedido, {
    nome: "Acme Distribuidora", razaoSocial: "ACME DISTRIBUIDORA LTDA", cnpj: "11222333000181", subdominio: "acme",
    dono: { nome: "Roberto Nunes", email: "roberto@acme.com.br" }, enviarConvite: true,
    plano: "pro", enterprise: false, limites: { vendedores: 40 }, recursos: { copilot: false }, demo: true, obs: "Cliente VIP",
  });
  // melhorias-69: o Enterprise é escolha do Master Admin — nasce no Ultra, com a marca.
  const ent = validarProvisionamento({ ...pedidoBom, plano: "enterprise" });
  assert.ok(ent.ok && ent.pedido.plano === "ultra" && ent.pedido.enterprise === true);
});

test("o pedido ruim volta com TODOS os campos errados de uma vez", () => {
  const r = validarProvisionamento({ nome: "A", cnpj: "123", subdominio: "app", dono: { nome: "", email: "x" }, plano: "platina", limites: { vendedores: "muitos" } });
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.deepEqual(Object.keys(r.erros).sort(), ["cnpj", "dono.email", "dono.nome", "limites.vendedores", "nome", "plano", "subdominio"]);
});

test("sem CNPJ e sem endereço também vale; o convite sai por padrão", () => {
  const r = validarProvisionamento({ nome: "Padaria do Zé", dono: { nome: "Zé", email: "ze@padaria.com" }, plano: "free" });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.pedido.cnpj, null);
  assert.equal(r.pedido.subdominio, null);
  assert.equal(r.pedido.enviarConvite, true);
  assert.equal(r.pedido.demo, false);
  assert.deepEqual(r.pedido.limites, {});
});

test("a resposta da BrasilAPI vira o que a tela mostra", () => {
  const d = lerRespostaDoCnpj("11222333000181", {
    razao_social: "ACME DISTRIBUIDORA LTDA", nome_fantasia: "ACME", descricao_situacao_cadastral: "ATIVA",
    municipio: "BELO HORIZONTE", uf: "MG", data_inicio_atividade: "2010-05-01", outra: 1,
  });
  assert.deepEqual(d, { cnpj: "11222333000181", razao_social: "ACME DISTRIBUIDORA LTDA", nome_fantasia: "ACME", situacao: "ATIVA", ativa: true, municipio: "BELO HORIZONTE", uf: "MG", abertura: "2010-05-01" });
  assert.equal(lerRespostaDoCnpj("1", { razao_social: "X", descricao_situacao_cadastral: "BAIXADA" })?.ativa, false);
  assert.equal(lerRespostaDoCnpj("1", { message: "CNPJ não encontrado" }), null);
  assert.equal(lerRespostaDoCnpj("1", null), null);
});
