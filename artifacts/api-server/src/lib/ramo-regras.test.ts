import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DA_CATEGORIA, RAMOS, RAMO_GERAL, SEMPRE, cnaeDaFicha, formatarCnae, lerConfigDosRamos, lerRamo, listaDeRamos, ramoDoCadastro,
  ramoDoCodigo, ramoParaTela, ramoPeloCnae, ramosComConfig,
} from "./ramo-regras.ts";
import { RECURSOS } from "./plano-regras.ts";
import { fichaDoCnpj } from "./prospeccao-regras.ts";

test("a categoria pelo CNAE principal: o começo mais longo vence; no cadastro, sem CNAE que bata, a geral", () => {
  assert.equal(ramoPeloCnae("9602501")?.codigo, "beleza"); // cabeleireiros, manicure e pedicure
  assert.equal(ramoPeloCnae("9602502")?.codigo, "beleza"); // estética
  assert.equal(ramoPeloCnae("4639701")?.codigo, "vendas_externas"); // atacado de alimentos
  assert.equal(ramoPeloCnae("5611201")?.codigo, "alimentacao"); // restaurantes
  assert.equal(ramoPeloCnae("4712100")?.codigo, "alimentacao"); // minimercado (varejo)
  assert.equal(ramoPeloCnae("3101200")?.codigo, "sob_medida"); // móveis
  assert.equal(ramoPeloCnae("6201501")?.codigo, "b2b"); // software sob encomenda
  assert.equal(ramoPeloCnae("0111301"), null); // agricultura: nenhuma
  assert.equal(ramoPeloCnae("96025"), null); // CNAE incompleto
  const teste = [{ ...RAMOS[0]!, codigo: "curto", cnaes: ["96"] }, { ...RAMOS[0]!, codigo: "longo", cnaes: ["9602"] }];
  assert.equal(ramoPeloCnae("9602501", teste)?.codigo, "longo");
  // O cadastro sempre entra numa categoria: nunca "todas".
  assert.equal(ramoDoCadastro("9602501"), "beleza");
  assert.equal(ramoDoCadastro("0111301"), RAMO_GERAL);
  assert.equal(ramoDoCadastro(null), RAMO_GERAL);
});

test("o CNAE da ficha e o CNAE escrito como a Receita escreve", () => {
  assert.equal(cnaeDaFicha(9602501), "9602501");
  assert.equal(cnaeDaFicha("96.02-5-01"), "9602501");
  assert.equal(cnaeDaFicha(""), null);
  assert.equal(formatarCnae("9602501"), "9602-5/01");
  const f = fichaDoCnpj("11222333000181", { razao_social: "BARBEARIA DE TESTE LTDA", cnae_fiscal: 9602501, cnae_fiscal_descricao: "Cabeleireiros, manicure e pedicure" });
  assert.equal(f?.cnae, "9602501");
  assert.equal(fichaDoCnpj("11222333000181", { razao_social: "SEM CNAE LTDA" })?.cnae, null);
});

test("a categoria que o Command Center manda: vazio ou \"todas\" = todas as funcionalidades; fora da lista não vale", () => {
  assert.deepEqual(lerRamo(""), { ok: true, valor: null });
  assert.deepEqual(lerRamo("todas"), { ok: true, valor: null });
  assert.deepEqual(lerRamo(null), { ok: true, valor: null });
  assert.deepEqual(lerRamo("beleza"), { ok: true, valor: "beleza" });
  assert.equal(lerRamo("padaria").ok, false);
  assert.equal(lerRamo(42).ok, false);
});

test("cada categoria vê só o que é dela: o resto sai do menu; as de sempre ficam", () => {
  for (const r of RAMOS) {
    for (const x of r.ve) assert.ok(x in RECURSOS && !SEMPRE.includes(x), `${r.codigo}: ${x}`);
    const t = ramoParaTela(r)!;
    for (const x of SEMPRE) assert.ok(!t.esconde.includes(x), `${r.codigo} esconde ${x}`);
    // O que ela vê mais o que some = tudo o que a categoria liga e desliga.
    assert.equal(t.esconde.length + r.ve.length, DA_CATEGORIA.length, r.codigo);
  }
  const beleza = ramoParaTela(ramoDoCodigo("beleza"))!;
  assert.ok(beleza.esconde.includes("prospeccao") && beleza.esconde.includes("marketing") && beleza.esconde.includes("propostas"));
  assert.deepEqual(beleza.servicos, ["barbearia"]);
  assert.deepEqual(ramoParaTela(ramoDoCodigo("vendas_externas"))!.servicos, ["produtos"]); // melhorias-103: só a aba Produtos
  assert.equal(ramoParaTela(null), null);
  assert.equal(listaDeRamos().length, RAMOS.length);
  assert.equal(new Set(RAMOS.map((r) => r.codigo)).size, RAMOS.length);
});

test("o que o Command Center grava vale por cima do padrão; o que não existe é recusado com a frase", () => {
  const { config, erros } = lerConfigDosRamos({ beleza: { ve: ["propostas", "whatsapp", "whatsapp"], servicos: ["barbearia", "orcamento"] } });
  assert.deepEqual(erros, []);
  assert.deepEqual(config.beleza, { ve: ["whatsapp", "propostas"], servicos: ["orcamento", "barbearia"] }); // na ordem do catálogo
  const ramos = ramosComConfig(config);
  const b = ramoParaTela(ramoDoCodigo("beleza", ramos))!;
  assert.ok(!b.esconde.includes("propostas") && b.esconde.includes("financeiro"));
  // As outras categorias continuam no padrão.
  assert.deepEqual(ramoDoCodigo("b2b", ramos)!.ve, ramoDoCodigo("b2b")!.ve);
  assert.match(lerConfigDosRamos({ padaria: { ve: [], servicos: [] } }).erros[0]!, /não existe/);
  assert.match(lerConfigDosRamos({ beleza: { ve: ["kanban"], servicos: [] } }).erros[0]!, /não é uma funcionalidade/); // as de sempre não entram
  assert.match(lerConfigDosRamos({ beleza: { ve: [], servicos: ["corte"] } }).erros[0]!, /não existe em Produtos/);
  assert.match(lerConfigDosRamos({ beleza: { servicos: [] } }).erros[0]!, /faltou/);
});

test("melhorias-103: o que foi gravado antes da aba Produtos continua vendo o catálogo; o gravado depois vale como está", async () => {
  const { migrarConfigGuardada, lerConfigDosRamos: ler, VERSAO_DAS_ABAS } = await import("./ramo-regras.ts");
  const antiga = { beleza: { ve: ["whatsapp"], servicos: ["barbearia"] }, geral: { ve: [], servicos: [] } };
  const lida = ler(migrarConfigGuardada(antiga)).config;
  assert.deepEqual(lida.beleza!.servicos, ["produtos", "barbearia"]);
  assert.deepEqual(lida.geral!.servicos, ["produtos"]);
  const nova = { beleza: { ve: ["whatsapp"], servicos: ["barbearia"], versao: VERSAO_DAS_ABAS } };
  assert.deepEqual(ler(migrarConfigGuardada(nova)).config.beleza!.servicos, ["barbearia"]);
  assert.equal(migrarConfigGuardada(null), null);
});
