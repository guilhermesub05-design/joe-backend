import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  PRECO_MENSAL, PRECO_VENDEDOR_AVULSO, MESES_PAGOS_NO_ANUAL, ENTERPRISE_A_PARTIR_DE, definirPrecosVigentes, mesmaTabela, precoNovoDaAssinatura, tabelaEmVigor,
  valorDoPacote, valorNaTabela, catalogoDosModulos,
} from "./cobranca-regras.ts";
import { CONFIG_PADRAO, aplicarConfig, lerConfigDosPlanos } from "./planos-config-regras.ts";

after(() => aplicarConfig(null));

test("os preços do Command Center valem para a cobrança: plano, usuário extra, piso e o anual", () => {
  const { config, erros } = lerConfigDosPlanos({ precosDosPlanos: { mensal: { pro: "249,90", personalizado: 59 }, avulso: 35, mesesAnual: 11, piso: 100 } });
  assert.deepEqual(erros, []);
  aplicarConfig(config);
  assert.equal(PRECO_MENSAL.pro, 249.9);
  assert.equal(PRECO_MENSAL.standard, 99, "o que não mudou fica");
  assert.equal(PRECO_VENDEDOR_AVULSO, 35);
  assert.equal(MESES_PAGOS_NO_ANUAL, 11);
  // Issue #17: o usuário extra é só do Personalizado; os planos fechados não vendem.
  assert.equal(valorDoPacote({ plano: "pro", ciclo: "mensal", avulsos: 2 }), 249.9);
  assert.equal(valorDoPacote({ plano: "pro", ciclo: "anual", avulsos: 1 }), 2748.9);
  assert.equal(valorDoPacote({ plano: "personalizado", ciclo: "mensal", avulsos: 1, modulos: { dashboard: 1 } }), 59 + 19 + 35);
  assert.equal(valorDoPacote({ plano: "personalizado", ciclo: "mensal", avulsos: 0, modulos: {} }), 100, "o piso do Command Center");
  aplicarConfig(null);
  assert.equal(PRECO_MENSAL.pro, 397);
  assert.equal(PRECO_VENDEDOR_AVULSO, 39);
  assert.equal(MESES_PAGOS_NO_ANUAL, 10);
});

test("o Enterprise (o a partir de) também se muda, até R$ 100 mil", () => {
  const { config, erros } = lerConfigDosPlanos({ precosDosPlanos: { enterprise: "1.497" } });
  assert.deepEqual(erros, []);
  aplicarConfig(config);
  assert.equal(ENTERPRISE_A_PARTIR_DE, 1497);
  aplicarConfig(null);
  assert.equal(ENTERPRISE_A_PARTIR_DE, 1497);
  // sob medida acima do Scale: igual ou abaixo do Scale é recusado
  assert.match(lerConfigDosPlanos({ precosDosPlanos: { enterprise: "997" } }).erros[0]!, /acima do Scale/);
  assert.match(lerConfigDosPlanos({ precosDosPlanos: { enterprise: 0 } }).erros[0]!, /Enterprise/);
});

test("o que vem estragado é recusado com a frase (e fica no que estava)", () => {
  const r = lerConfigDosPlanos({ precosDosPlanos: { mensal: { pro: 0, ultra: "muito" }, avulso: -1, mesesAnual: 13 } });
  assert.equal(r.erros.length, 4);
  assert.match(r.erros[0]!, /O preço do Essencial: de R\$ 1/);
  assert.match(r.erros[3]!, /de 1 a 12 meses/);
  assert.deepEqual(r.config.precosDosPlanos, CONFIG_PADRAO.precosDosPlanos);
});

test("o Pacote de IA não se vende mais: fora do catálogo, mesmo que a configuração antiga tenha preço para ele", () => {
  const { config } = lerConfigDosPlanos({ precos: { ia: 30, dashboard: 25 } });
  assert.equal(config.precos.ia, undefined);
  aplicarConfig(config);
  assert.ok(!("ia" in catalogoDosModulos()));
  assert.equal(catalogoDosModulos().dashboard!.preco, 25);
  aplicarConfig(null);
  assert.ok(!("ia" in catalogoDosModulos()));
});

test("a tabela de antes diz quem assinava pelo preço de tabela; o valor combinado não bate com nenhuma", () => {
  aplicarConfig(null);
  const daCem = { ...tabelaEmVigor(), modulos: { ...tabelaEmVigor().modulos, ia: 30 } };
  const pers = { plano: "personalizado" as const, ciclo: "mensal" as const, avulsos: 1, modulos: { funil: 1, ia: 2 } };
  assert.equal(valorNaTabela(pers, daCem), 249 + 79 + 60 + 39, "numa tabela que cobrava o Pacote de IA");
  assert.equal(valorDoPacote(pers), 249 + 79 + 39, "agora não");
  const { config } = lerConfigDosPlanos({ precosDosPlanos: { mensal: { ultra: 1297 } } });
  const antes = tabelaEmVigor();
  aplicarConfig(config);
  const agora = tabelaEmVigor();
  assert.ok(!mesmaTabela(antes, agora) && mesmaTabela(antes, { ...antes, modulos: { ...antes.modulos } }));
  const ult = { plano: "ultra" as const, ciclo: "anual" as const, avulsos: 0 };
  assert.equal(valorNaTabela(ult, antes), 11970);
  assert.equal(valorDoPacote(ult), 12970);
  aplicarConfig(null);
});

test("a regra da melhorias-51 continua com a tabela de então, mesmo com o anual trocado", () => {
  definirPrecosVigentes({ mensal: { ...PRECO_MENSAL }, avulso: 40, mesesAnual: 12 });
  // Standard anual a R$ 199 nos 10 meses de então (o Standard não vende mais usuário extra).
  assert.deepEqual(precoNovoDaAssinatura({ plano: "standard", ciclo: "anual", avulsos: 0, valor: 1990 }), { antes: 1990, depois: 99 * 12 });
  definirPrecosVigentes(null);
});
