// Issue #35 (pacote de coerência): uma verdade só por assunto.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TETO_DE_NEGOCIOS_ATIVOS, cabeNegocioAtivo, entraAtivo, ativosQueEntram, fraseDoTetoDeNegocios, MATRIZ_PADRAO, COTAS } from "./plano-regras.ts";
import { comOGratuito, perdasDaGrade } from "./planos-coerencia-regras.ts";
import { artigosEmVigor, textoDosPlanos, buscarArtigos, ARTIGOS } from "./ajuda-artigos.ts";
import { vitrineDosPlanos, vitrineDoPersonalizado } from "./vitrine-regras.ts";
import { cotasEfetivasPorPlano } from "./plano-regras.ts";
import { lerSinais, reguaDoRisco } from "./carteira-regras.ts";
import { descreverDecisao } from "./funil/decisoes-regras.ts";
import { CONFIG_PADRAO, catalogoDaConfig, lerConfigDosPlanos, semATabelaAntiga } from "./planos-config-regras.ts";
import { pacoteDeRecarga } from "./ia-carteira-regras.ts";
import { PRECO_VENDEDOR_AVULSO_PADRAO, MESES_PAGOS_NO_ANUAL_PADRAO } from "./cobranca-regras.ts";
import { planosDoRecurso } from "./plano-regras.ts";
import { negociosPorContato } from "./contatos-negocios-regras.ts";
import { alinharComImplantacao } from "./carteira-regras.ts";

test("o Gratuito (isca): 1 usuário e teto de 30 negócios ativos; os pagos e o Custom sem teto", () => {
  assert.equal(COTAS.free.usuarios, 1);
  assert.deepEqual(TETO_DE_NEGOCIOS_ATIVOS, { free: 30, standard: null, pro: null, business: null, ultra: null });
  assert.ok(cabeNegocioAtivo("free", 29));
  assert.ok(!cabeNegocioAtivo("free", 30), "o 31º não cabe");
  assert.ok(!cabeNegocioAtivo("free", 25, 6), "a planilha que passaria do teto não entra");
  assert.ok(cabeNegocioAtivo("free", 500, 1, true), "o Custom não tem teto");
  assert.ok(cabeNegocioAtivo("standard", 10_000));
  const f = fraseDoTetoDeNegocios(30, 99);
  assert.match(f, /até 30 negócios ativos/);
  assert.match(f, /Starter \(R\$ 99\/mês\)/);
  assert.match(f, /nada do que você já tem se perde/);
});

test("a virada da matriz gravada acrescenta o Gratuito sem tirar plano nenhum", () => {
  assert.deepEqual(comOGratuito(["standard", "pro", "business", "ultra"], "standard"), ["free", "standard", "pro", "business", "ultra"]);
  assert.deepEqual(comOGratuito(null, "pro"), ["free", "pro", "business", "ultra"], "linha pelo mínimo vira lista");
  assert.deepEqual(comOGratuito(["free", "ultra"], "free"), ["free", "ultra"], "já tinha: fica igual");
});

test("a ajuda conta os planos lendo a MESMA vitrine (o Custom com 500 conversas)", () => {
  const cards = vitrineDosPlanos(MATRIZ_PADRAO, cotasEfetivasPorPlano(MATRIZ_PADRAO));
  const pers = vitrineDoPersonalizado(MATRIZ_PADRAO, catalogoDaConfig(CONFIG_PADRAO), { base: 249, vendedores: 5, avulso: 39, requisitos: {}, inclui: {} });
  const t = textoDosPlanos(cards, { ...pers, piso: 347 });
  assert.match(t, /^Gratuito \(grátis\): Até 1 usuário; Sem o agente de IA; Até 30 negócios ativos no funil/m);
  assert.match(t, /^Starter \(R\$ 99\/mês\): Tudo do Gratuito/m);
  assert.match(t, /^Scale \(R\$ 897\/mês\):.*JOE Copilot/m);
  // Grade enxuta (#37): o Custom é sob consulta (sem preço público).
  assert.match(t, /Custom \(sob consulta, com o consultor\).*500 conversas de IA/);
  assert.doesNotMatch(t, /347|249/);
  // O Essential não "promete" o que é do Pro: o card só lista o que ele tem.
  const essential = t.split("\n").find((l) => l.startsWith("Essential"))!;
  assert.doesNotMatch(essential, /Hub Financeiro|Copilot|Contratos/);
  const artigos = artigosEmVigor({ planos: cards, personalizado: pers });
  assert.equal(artigos.length, ARTIGOS.length);
  assert.equal(artigos.find((a) => a.id === "planos")!.texto, textoDosPlanos(cards, pers));
  assert.equal(buscarArtigos("os planos do JOE", 1, artigos)[0]!.id, "planos");
});

test("uma régua de risco só: conta em atenção ou em risco nunca é upsell ao mesmo tempo", () => {
  const base = { status: "ativo", mrrCentavos: 10000, ganhoDia: "2025-01-10", renovacao: { data: "2027-06-01", automatica: true }, csFase: null, csNivel: null, csScore: null };
  // neutro (10) + 70 dias sem contato (25) = 35 → atenção; satisfeito o bastante para upsell? não: atenção bloqueia.
  const l = lerSinais({ ...base, sentimento: "neutro", engaj: { nivel: "frio", dias: 70 } }, "2026-11-20", 20000);
  assert.equal(l.risco.nivel, "medio");
  assert.equal(l.upsell.sinais.length, 0, "em atenção: sem upsell");
  assert.deepEqual([reguaDoRisco("alto"), reguaDoRisco("medio"), reguaDoRisco("baixo")], ["risco", "atencao", "saudavel"]);
  const ok = lerSinais({ ...base, sentimento: "positivo", engaj: { nivel: "ativo", dias: 3 } }, "2026-11-20", 20000);
  assert.equal(ok.risco.nivel, "baixo");
  assert.ok(ok.upsell.pontos > 0);
});

test("o fluxo segurado pelo QR diz o motivo (o agente só responde pela API oficial)", () => {
  const d = descreverDecisao("precisa_oficial");
  assert.equal(d.tom, "erro");
  assert.match(d.titulo, /só responde pela API oficial/);
  assert.match(d.explicacao, /WhatsApp › API oficial/);
});

test("revisão do #36: com 30 ativos, o perdido entra (tela e planilha); o 31º ativo continua bloqueado", () => {
  const ativos = 30;
  // Tela: o card criado na coluna de perda não conta; o ativo conta e não cabe.
  const cardPerdido = { estagio: "prospeccao", perdido: true };
  assert.equal(entraAtivo(cardPerdido), false);
  assert.ok(!entraAtivo(cardPerdido) || cabeNegocioAtivo("free", ativos), "o perdido não passa pela porta do teto");
  const cardAtivo = { estagio: "prospeccao" };
  assert.ok(entraAtivo(cardAtivo) && !cabeNegocioAtivo("free", ativos, 1), "o 31º ativo pela tela: bloqueado");
  // Planilha: só perdidos (e ganho/Histórico) → 0 contam, entra; com 1 ativo junto → bloqueia a planilha.
  const soPerdidos = [{ estagio: "prospeccao", perdido: true }, { estagio: "prospeccao", perdido: true }, { estagio: "ganho" }, { estagio: "prospeccao", arquivado: true }];
  assert.equal(ativosQueEntram(soPerdidos), 0);
  const comUmAtivo = [...soPerdidos, { estagio: "prospeccao" }];
  assert.equal(ativosQueEntram(comUmAtivo), 1);
  assert.ok(!cabeNegocioAtivo("free", ativos, ativosQueEntram(comUmAtivo)), "o 31º ativo pela planilha: bloqueado");
});

test("grade enxuta (#37): preço, franquia, destaque e extras de uma fonte só", () => {
  const cards = vitrineDosPlanos(MATRIZ_PADRAO, cotasEfetivasPorPlano(MATRIZ_PADRAO), CONFIG_PADRAO);
  const p = Object.fromEntries(cards.map((c) => [c.chave, c]));
  assert.deepEqual(cards.map((c) => [c.nome, c.preco, c.cotas.usuarios, c.conversas]), [
    ["Gratuito", 0, 1, 0], ["Starter", 99, 2, 0], ["Essential", 297, 3, 300], ["Pro", 497, 8, 1000], ["Scale", 897, 15, 2500],
  ]);
  assert.equal(cards.filter((c) => c.popular).map((c) => c.chave).join(), "pro", "o Essential é o plano principal");
  assert.equal(p.business!.conversas_no_teste, 100);
  // A franquia do card não depende da variável JOE_IA_LIMITE (a "100 conversas" da 127 vinha dela).
  const antes = process.env.JOE_IA_LIMITE; process.env.JOE_IA_LIMITE = "0,0,100";
  try { assert.equal(vitrineDosPlanos(MATRIZ_PADRAO, cotasEfetivasPorPlano(MATRIZ_PADRAO), CONFIG_PADRAO).find((c) => c.chave === "pro")!.conversas, 300); }
  finally { if (antes === undefined) delete process.env.JOE_IA_LIMITE; else process.env.JOE_IA_LIMITE = antes; }
  // A configuração gravada antes da grade (ex.: Essential a R$ 149) deixa de valer para preços, franquias e destaque.
  const velha = { tabela: "2027b", ia: "conversas", precosDosPlanos: { mensal: { pro: 149 } }, popular: "business", tokens: { pro: 400000 } };
  const { config } = lerConfigDosPlanos(semATabelaAntiga(velha));
  assert.deepEqual([config.precosDosPlanos.mensal.pro, config.popular, config.tokens.pro / 4000], [297, "pro", 300]);
  assert.equal(pacoteDeRecarga(undefined).centavos, 3900, "pacote extra: +250 conversas por R$ 39");
  assert.equal(PRECO_VENDEDOR_AVULSO_PADRAO, 39);
  assert.equal(MESES_PAGOS_NO_ANUAL_PADRAO, 10);
  const t = textoDosPlanos(cards, null, { usuario: 39, pacote: 39, mesesAnual: 10 });
  assert.match(t, /Extras: usuário extra R\$ 39\/mês; pacote extra de IA \+250 conversas por R\$ 39; no anual, 12 meses pelo preço de 10; o custo da Meta/);
  assert.match(t, /Enterprise \(sob consulta\): acima do Scale/);
});

test("grade enxuta (#37): cadeados — o que cada plano abre e o que perde na virada (herança de quem paga)", () => {
  for (const [r, min] of [["funil", "pro"], ["b2bai", "business"], ["propostas", "pro"], ["ranking", "pro"], ["team", "pro"], ["financeiro", "business"], ["margem", "business"], ["comissoes", "business"], ["carteira", "business"], ["analytics_bi", "business"], ["copilot", "ultra"], ["cs", "ultra"], ["contratos", "ultra"], ["portais", "ultra"]] as const) {
    assert.equal(planosDoRecurso(r)[0], min, r);
  }
  assert.ok(!planosDoRecurso("funil").includes("standard"), "o Starter não tem o agente");
  // Na matriz gravada de antes (b2bai no Essential, funil no Pro): o Essential perde as campanhas; ninguém perde o agente.
  const perdas = perdasDaGrade(new Map([["b2bai", ["pro", "business", "ultra"]], ["funil", ["business", "ultra"]]]));
  assert.deepEqual(perdas, { pro: ["b2bai"] });
  assert.equal(entraAtivo({ estagio: "prospeccao" }), true);
});

test("Contatos (#37): os negócios do cliente pelo vínculo, e-mail, telefone ou empresa (Histórico incluído)", () => {
  const c = [{ id: 1, empresa: "Acme", email: "a@acme.com", telefone: "(11) 99999-0000" }, { id: 2, empresa: "Beta" }, { id: 3, empresa: "Sem negócio" }];
  const n = [{ id: 10, contactId: 2 }, { id: 11, empresa: "ACME " }, { id: 12, email: "A@acme.com", empresa: "Outra" }, { id: 13, telefone: "5511999990000" }, { id: 14, contactId: 1 }];
  const r = negociosPorContato(c, n);
  assert.deepEqual([r.get(1), r.get(2), r.get(3)], [4, 1, 0]);
});

test("régua única (#37): o cliente em implantação tem a leitura da Implantação também na Carteira", () => {
  const base = { risco: { pontos: 60, nivel: "alto" as const, sinais: [] }, upsell: { pontos: 0, nivel: "baixa" as const, sinais: [] } };
  assert.equal(alinharComImplantacao(base, "atencao").risco.nivel, "medio");
  assert.equal(alinharComImplantacao(base, "saudavel").risco.nivel, "baixo");
  assert.equal(alinharComImplantacao(base, null).risco.nivel, "alto", "fora da implantação, a Carteira manda");
});
