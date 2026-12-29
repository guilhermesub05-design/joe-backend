import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { MATRIZ_PADRAO, cotasEfetivasPorPlano, type Matriz } from "./plano-regras.ts";
import { TESTE_DO_CADASTRO, detalheSemONome, vitrineDosPlanos, vitrineDoPersonalizado } from "./vitrine-regras.ts";
import { CONFIG_PADRAO, lerConfigDosPlanos, catalogoDaConfig } from "./planos-config-regras.ts";
import { INCLUI_O_MODULO, MODULOS_PADRAO, REQUISITO_DO_MODULO } from "./cobranca-regras.ts";

const cards = (m: Matriz, cfg = CONFIG_PADRAO) => vitrineDosPlanos(m, cotasEfetivasPorPlano(m), cfg);
const linhas = (c: { itens: { t: string }[] }) => c.itens.map((i) => i.t);

describe("a vitrine dos planos (a tela de Planos e o site)", () => {
  test("a escada (reformulação PME, #17): Starter, Essential, Pro e Scale à venda, cada um com o que o de baixo tem", () => {
    const [free, std, pro, bus, ultra] = cards(MATRIZ_PADRAO);
    assert.deepEqual([free!.preco, std!.preco, pro!.preco, bus!.preco, ultra!.preco], [0, 99, 297, 497, 897]);
    // Issue #35: o Gratuito volta à vitrine como isca (a conta grátis); os pagos continuam à venda.
    assert.deepEqual([free!.na_vitrine, std!.na_vitrine, pro!.na_vitrine, bus!.na_vitrine, ultra!.na_vitrine], [true, true, true, true, true]);
    assert.deepEqual([std!.nome, pro!.nome, bus!.nome, ultra!.nome], ["Starter", "Essential", "Pro", "Scale"]);
    assert.deepEqual(free!.novos, ["Kanban CRM", "Contatos", "Agenda"], "o Gratuito (#35): Kanban, Contatos e Agenda");
    assert.equal(free!.teto_negocios, 30);
    assert.equal(std!.base, "free", "o Starter tem tudo o que o Gratuito tem");
    assert.ok(std!.novos.includes("Disparo por WhatsApp") && std!.novos.includes("Suporte") && !std!.novos.includes("Contatos"));
    assert.ok(linhas(std!).includes("WhatsApp manual (conexão por QR de reserva, com aviso de risco)") && linhas(std!).includes("Sem o agente de IA"));
    // O riscado diz de onde vem: "Não inclui (vem no Starter)".
    assert.equal(free!.fora_no, "Starter");
    assert.ok(free!.fora.length > 0);
    assert.equal(pro!.base, "standard");
    // Grade enxuta (#37): o Essential tem o agente (funil), Propostas, Ranking e Equipe; as campanhas (JOE AI) são do Pro.
    assert.ok(pro!.novos.includes("Funil de Vendas") && pro!.novos.includes("Propostas") && pro!.novos.includes("Ranking & Prêmios") && pro!.novos.includes("Equipe") && !pro!.novos.includes("Módulo JOE AI"));
    assert.equal(pro!.popular, true, "o Essential é o plano principal");
    assert.equal(bus!.base, "pro");
    assert.ok(bus!.novos.includes("Hub Financeiro") && bus!.novos.includes("Comissões") && bus!.novos.includes("Marketing & Tráfego") && bus!.novos.includes("Módulo JOE AI"));
    assert.equal(ultra!.base, "business");
    assert.ok(ultra!.novos.includes("JOE Copilot") && ultra!.novos.includes("Contratos com assinatura") && ultra!.novos.includes("Marca própria (White-Label)"));
    assert.equal(bus!.popular, false, "grade enxuta (#37): o destaque é o Essential");
    assert.deepEqual([std!.cotas.usuarios, pro!.cotas.usuarios, bus!.cotas.usuarios, ultra!.cotas.usuarios], [2, 3, 8, 15]);
    assert.deepEqual([std!.conversas, pro!.conversas, bus!.conversas, ultra!.conversas], [0, 300, 1000, 2500]);
  });


  test("o card pronto: os usuários, as conversas de IA (nunca tokens), o Copilot e as linhas livres (com destaque)", () => {
    const [free, std, pro, bus, ultra] = cards(MATRIZ_PADRAO);
    assert.deepEqual(linhas(free!).slice(0, 3), ["Até 1 usuário", "Sem o agente de IA", "Até 30 negócios ativos no funil"], "o Gratuito (#35): 1 usuário, sem IA, até 30 negócios ativos");
    assert.ok(linhas(free!).includes("Follow-ups com lembrete na Agenda"));
    assert.deepEqual(linhas(std!).slice(0, 1), ["Tudo do Gratuito"]);
    assert.deepEqual(linhas(std!).slice(1, 3), ["Até 2 usuários", "Sem o agente de IA"]);
    // O teste do cadastro (o Pro) rotula as conversas do teste à parte da franquia.
    assert.deepEqual([bus!.conversas_no_teste, std!.conversas_no_teste], [100, null]);
    assert.deepEqual(linhas(pro!).slice(0, 3), ["Tudo do Starter", "Até 3 usuários", "IA do JOE: 300 conversas por mês"]);
    for (const c of [free, std, pro, bus, ultra]) assert.ok(!linhas(c!).some((l) => /tokens/.test(l)), `${c!.chave}: o card não fala de tokens`);
    assert.ok(linhas(pro!).includes("Score de qualificação de leads"));
    assert.deepEqual(linhas(bus!).slice(0, 3), ["Tudo do Essential", "Até 8 usuários", "IA do JOE: 1.000 conversas por mês"]);
    assert.deepEqual(bus!.itens.find((i) => /14 dias/.test(i.t)), { t: "14 dias grátis para testar", destaque: true }, "o '*' da linha livre vira destaque");
    assert.deepEqual(linhas(ultra!).slice(0, 3), ["Tudo do Pro", "Até 15 usuários", "IA do JOE: 2.500 conversas por mês"]);
    assert.equal(ultra!.itens.find((i) => /Copilot —/.test(i.t))?.t, "JOE Copilot — reuniões ilimitadas");
    assert.deepEqual(ultra!.fora, []);
  });


  test("o que o Master Admin escreve no Command Center vai para o card", () => {
    const { config, erros } = lerConfigDosPlanos({
      textos: { dashboard: "Painel do dia" }, planos: { pro: { para: "Para times que vendem todo dia", extras: "*Onboarding em 1 dia\nTreinamento" } },
      tokens: { pro: 2_000_000 }, cotas: { pro: { usuarios: 7 } }, popular: "ultra",
    });
    assert.deepEqual(erros, []);
    const m = MATRIZ_PADRAO;
    const pro = vitrineDosPlanos(m, { ...cotasEfetivasPorPlano(m), pro: { ...cotasEfetivasPorPlano(m).pro, usuarios: config.cotas.pro.usuarios } }, config)[2]!;
    assert.equal(pro.para, "Para times que vendem todo dia");
    assert.ok(linhas(pro).includes("Painel do dia") && !linhas(pro).some((l) => /tokens/.test(l)) && linhas(pro).includes("Até 7 usuários"));
    assert.deepEqual(pro.itens.slice(-2), [{ t: "Onboarding em 1 dia", destaque: true }, { t: "Treinamento" }]);
    assert.equal(pro.popular, false);
  });


  test("com chave por plano, o card só diz \"Tudo do Standard\" quando é verdade", () => {
    const [, , pro] = cards({ ...MATRIZ_PADRAO, contatos: ["standard"] });
    assert.equal(pro!.base, null, "o Pro ficou sem os Contatos que o Standard tem");
    assert.ok(!pro!.recursos.includes("Contatos") && pro!.novos.includes("Kanban CRM"));
  });

  test("o teste do cadastro é o Pro (a chave business) por 14 dias", () => {
    assert.deepEqual(TESTE_DO_CADASTRO, { plano: "business", dias: 14 });
  });

});

describe("a configuração dos planos (o Command Center)", () => {
  test("o que vem estragado é recusado com o motivo; o que falta fica no padrão", () => {
    const { config, erros } = lerConfigDosPlanos({ cotas: { pro: { vendedores: -1, reunioes: "" } }, tokens: { ultra: 1.5 }, precos: { dashboard: "abc", carteira: "39,90", marketing: null }, popular: "premium" });
    assert.equal(erros.length, 4, erros.join(" | "));
    assert.equal(config.cotas.pro.vendedores, null, "o estragado fica no padrão (o Essential não limita a Equipe)");
    assert.equal(config.cotas.pro.reunioes, null, "vazio é ilimitado");
    assert.equal(config.precos.carteira, 39.9);
    assert.equal(config.precos.marketing, null, "sem preço: não vende avulso");
    assert.equal(lerConfigDosPlanos(undefined).erros.length, 0);
    assert.deepEqual(lerConfigDosPlanos(undefined).config, CONFIG_PADRAO);
  });

  test("o Custom: a base (o Gratuito com o Suporte) e cada funcionalidade avulsa com o preço, em ordem; sem preço, fora da tabela", () => {
    const { config } = lerConfigDosPlanos({ precos: { marketing: null, dashboard: 25 } });
    const pers = vitrineDoPersonalizado(MATRIZ_PADRAO, catalogoDaConfig(config), { base: 49, vendedores: 5, avulso: 29, requisitos: REQUISITO_DO_MODULO, inclui: INCLUI_O_MODULO }, config);
    assert.deepEqual(pers.base_itens, ["Kanban CRM — 4 estágios", "Contatos e clientes", "Agenda de reuniões e compromissos", "Suporte em português"]);
    assert.equal(pers.conversas, 500, "issue #35: o Custom tem 500 conversas de IA (decisão do B5)");
    const chaves = pers.itens.map((i) => i.chave);
    assert.ok(!chaves.includes("kanban") && !chaves.includes("contatos") && !chaves.includes("suporte") && !chaves.includes("marketing"));
    assert.ok(!chaves.includes("ia"), "melhorias-101: o Pacote de IA não se vende mais");
    assert.equal(pers.itens.find((i) => i.chave === "dashboard")!.preco, 25);
    assert.deepEqual(pers.itens.find((i) => i.chave === "contratos")!.requisito, "propostas");
    assert.deepEqual(pers.itens.find((i) => i.chave === "funil")!.inclui, ["whatsapp"]);
    assert.equal(Object.keys(MODULOS_PADRAO).length, 24); // melhorias-82: + a Marca própria (White-Label)
  });

  test("a linha de baixo da tabela não repete o nome", () => {
    assert.equal(detalheSemONome("Hub Financeiro", "Hub Financeiro: fluxo de caixa e contas a pagar"), "Fluxo de caixa e contas a pagar");
    assert.equal(detalheSemONome("Módulo JOE AI", "Módulo JOE AI — campanhas e disparo inteligente"), "Campanhas e disparo inteligente");
    assert.equal(detalheSemONome("War Room", "War Room (chat interno do time)"), "Chat interno do time");
    assert.equal(detalheSemONome("JOE Copilot", "JOE Copilot"), "");
    assert.equal(detalheSemONome("Ranking & Prêmios", "Ranking & Prêmios gamificados"), "Ranking & Prêmios gamificados");
    assert.equal(detalheSemONome("Implantação (CS)", "Implantação: o onboarding"), "Implantação: o onboarding");
  });
});

test("a tela de Planos do app desenha os cards que o servidor manda (sem preço escrito à mão)", () => {
  const html = fs.readFileSync(path.join(import.meta.dirname, "..", "..", "public", "index.html"), "utf8");
  assert.ok(html.includes("planoUso.vitrine") || html.includes("u.vitrine"), "o renderPlanos novo lê a vitrine do servidor");
  assert.ok(html.includes("pl54Desenhar"), "o desenho dos cards da melhorias-54 está na página");
});
