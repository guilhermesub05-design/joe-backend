// Issue #17 — o aceite: piso, sugestão de plano, limite de usuários, franquia de IA, implantação negociada e o
// preço de fundador; e o modo leitura depois do teste de 14 dias do Pro.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sugestaoDePlanoFechado, implantacaoDoPacote, implantacaoJaFeita, lerImplantacaoNegociada, precoMensalComTrava, lerPrecoTravado } from "./precos-2027-regras.ts";
import { valorDoPacote, PLANOS_NA_VITRINE, estaNaVitrine, PRECO_MENSAL } from "./cobranca-regras.ts";
import { COTAS, dentroDaCota, NOME_PLANO } from "./plano-regras.ts";
import { limitesDeIa } from "./ia-limite-regras.ts";
import { emModoLeitura, liberadoNaLeitura } from "./modo-leitura-regras.ts";
import { TESTE_DO_CADASTRO } from "./vitrine-regras.ts";

test("a tabela PME (#17): Standard R$ 99, Essential R$ 297, Pro R$ 497, Scale R$ 897 e o Custom à venda", () => {
  assert.deepEqual([NOME_PLANO.pro, NOME_PLANO.business, NOME_PLANO.ultra], ["Essential", "Pro", "Scale"]);
  assert.deepEqual([PRECO_MENSAL.pro, PRECO_MENSAL.business, PRECO_MENSAL.ultra, PRECO_MENSAL.personalizado], [297, 497, 897, 249]);
  assert.deepEqual([...PLANOS_NA_VITRINE], ["standard", "pro", "business", "ultra", "personalizado"]);
  assert.ok(estaNaVitrine("standard") && !estaNaVitrine("free"), "o Standard volta à venda; o Gratuito fica fora");
  assert.deepEqual(TESTE_DO_CADASTRO, { plano: "business", dias: 14 }, "o cadastro ganha 14 dias do Pro");
});

test("piso do Custom: nunca menos de R$ 347 por mês", () => {
  const p = (modulos: Record<string, number>, avulsos = 0) => valorDoPacote({ plano: "personalizado", ciclo: "mensal", avulsos, modulos });
  assert.equal(p({}), 347);
  assert.equal(p({ dashboard: 1 }), 347, "249 + 19 = 268 fica no piso");
  assert.equal(p({ dashboard: 1, funil: 1, financeiro: 1 }), 249 + 19 + 79 + 49, "acima do piso, a soma");
  assert.equal(p({ dashboard: 1 }, 3), 249 + 19 + 3 * 39, "usuário extra a R$ 39");
});

test("sugestão de plano fechado: quando o montado custa o mesmo ou mais que um plano que já tem tudo aquilo", () => {
  // Pouca coisa: o Custom é o caminho (no piso), sem sugestão.
  assert.equal(sugestaoDePlanoFechado({ modulos: { dashboard: 1 }, extras: 0 }), null);
  // O Custom já traz 5 usuários e o Essential cobre 3: o Essential nunca é a sugestão (não cabe a equipe).
  const montado = { dashboard: 1, propostas: 1, produtos: 1, whatsapp: 1, chat: 1 };
  assert.equal(sugestaoDePlanoFechado({ modulos: montado, extras: 0 }), null, "R$ 374 com 5 usuários: o Pro (R$ 497) custa mais");
  // Muita coisa: a soma passa de R$ 497 e o Pro tem tudo isso (e 8 usuários). Sem Propostas: no Custom
  // elas trazem o aceite online (o portal do cliente, que nos planos fechados é do Scale).
  const muito = { dashboard: 1, produtos: 1, whatsapp: 1, chat: 1, prospeccao: 1, caixa: 1, team: 1, ranking: 1, b2bai: 1, contatos: 1, analytics_bi: 1 };
  const s = sugestaoDePlanoFechado({ modulos: muito, extras: 0 });
  assert.ok(s, "sugere um plano fechado");
  assert.equal(s!.plano, "business");
  assert.equal(s!.nome, "Pro");
  assert.equal(s!.economia, valorDoPacote({ plano: "personalizado", ciclo: "mensal", avulsos: 0, modulos: muito }) - 497, "a economia é o montado menos o Pro");
  // 9 usuários só cabem no Scale, que custa mais que o montado — sem sugestão.
  assert.equal(sugestaoDePlanoFechado({ modulos: montado, extras: 4 }), null);
  // Com o caixa, a carteira e o Agente WhatsApp (do Pro) e 7 usuários, o Pro (8 usuários, R$ 497) passa a ser o caminho.
  const s3 = sugestaoDePlanoFechado({ modulos: { dashboard: 1, produtos: 1, whatsapp: 1, funil: 1, financeiro: 1, marketing: 1, carteira: 1, chat: 1 }, extras: 2 });
  assert.equal(s3?.plano, "business");
  // Contratos é do Scale: quem marca Contratos e pouca coisa fica no Custom (R$ 463 < R$ 897).
  assert.equal(sugestaoDePlanoFechado({ modulos: { dashboard: 1, propostas: 1, contratos: 1, produtos: 1, whatsapp: 1, funil: 1 }, extras: 0 }), null);
  // O Custom nunca é o caminho mais barato para ter TUDO o que um plano fechado tem.
  const tudoDoScale = { contatos: 1, team: 1, caixa: 1, ranking: 1, dashboard: 1, prospeccao: 1, propostas: 1, contratos: 1, produtos: 1, whatsapp: 1, funil: 1, chat: 1, integracoes: 1, analytics_bi: 1, copilot: 1, copilot_vivo: 1, b2bai: 1, financeiro: 1, governanca: 1, marketing: 1, cs: 1, carteira: 1, marca_propria: 1 };
  // (reformulação PME, #17: o Scale traz a Marca própria; sem ela, tudo junto no Custom dá R$ 865, abaixo dos R$ 897)
  assert.ok(sugestaoDePlanoFechado({ modulos: tudoDoScale, extras: 0 }), "com tudo marcado, sempre aparece um plano fechado");
});

test("limite de usuários por plano (reformulação PME, #17): 2, 3, 8 e 15 (no servidor)", () => {
  assert.deepEqual([COTAS.standard.usuarios, COTAS.pro.usuarios, COTAS.business.usuarios, COTAS.ultra.usuarios], [2, 3, 8, 15]);
  assert.equal(dentroDaCota("standard", "usuarios", 2), false);
  assert.equal(dentroDaCota("pro", "usuarios", 2), true);
  assert.equal(dentroDaCota("pro", "usuarios", 3), false);
  assert.equal(dentroDaCota("business", "usuarios", 7), true);
  assert.equal(dentroDaCota("ultra", "usuarios", 15), false);
});

test("franquia de IA em conversas (reformulação PME, #17): Standard sem IA, 300, 1.000 e 2.500 por mês", () => {
  const l = limitesDeIa(undefined);
  assert.deepEqual([l.standard, l.pro, l.business, l.ultra], [0, 300, 1000, 2500]);
});

test("implantação: só no Custom; negociada com motivo; abatida no anual; junto da 1ª mensalidade no mensal", () => {
  assert.deepEqual(implantacaoDoPacote({ plano: "business", ciclo: "mensal" }), { tem: false, tabela: 0, valor: 0, desconto: 0, abatida: false, cobrar: 0 }, "planos fechados: sem implantação");
  assert.deepEqual(implantacaoDoPacote({ plano: "personalizado", ciclo: "mensal" }), { tem: true, tabela: 1497, valor: 1497, desconto: 0, abatida: false, cobrar: 1497 });
  assert.deepEqual(implantacaoDoPacote({ plano: "personalizado", ciclo: "mensal", negociada: { valor: 997 } }), { tem: true, tabela: 1497, valor: 997, desconto: 500, abatida: false, cobrar: 997 });
  assert.deepEqual(implantacaoDoPacote({ plano: "personalizado", ciclo: "anual", negociada: { valor: 997 } }), { tem: true, tabela: 1497, valor: 997, desconto: 500, abatida: true, cobrar: 0 });
  assert.deepEqual(lerImplantacaoNegociada({ valor: "997", motivo: " parceiro  de lançamento " }), { ok: true, valor: 997, motivo: "parceiro de lançamento" });
  assert.equal(lerImplantacaoNegociada({ valor: 997 }).ok, false, "desconto sem motivo é recusado");
  assert.deepEqual(lerImplantacaoNegociada({ valor: 1497 }), { ok: true, valor: 1497, motivo: null }, "valor de tabela não pede motivo");
  assert.equal(lerImplantacaoNegociada({ valor: 2000, motivo: "x" }).ok, false, "acima da tabela, não");
});

test("preço de fundador: travado por empresa, só no plano dele, até a data, nunca acima da tabela", () => {
  const agora = new Date("2027-01-10T12:00:00Z");
  const trava = { plano: "business" as const, mensal: 497, motivo: "fundador", aprovadoPor: "Leandro", em: "2026-12-26", ate: "2027-12-31" };
  assert.deepEqual(precoMensalComTrava("business", 697, trava, agora), { mensal: 497, travado: true });
  assert.deepEqual(precoMensalComTrava("ultra", 1197, trava, agora), { mensal: 1197, travado: false }, "outro plano: tabela");
  assert.deepEqual(precoMensalComTrava("business", 697, { ...trava, ate: "2027-01-01" }, agora), { mensal: 697, travado: false }, "vencida: tabela");
  assert.deepEqual(precoMensalComTrava("business", 400, trava, agora), { mensal: 400, travado: true }, "nunca acima da tabela");
  assert.equal(lerPrecoTravado({ plano: "business", mensal: "497", motivo: "" }).ok, false, "sem motivo, não");
  assert.equal(lerPrecoTravado({ plano: "standard", mensal: 49, motivo: "x" }).ok, false, "plano fora da venda, não");
});

test("modo leitura: acabado o teste do cadastro sem assinatura; quem nunca teve o teste segue como estava", () => {
  const agora = new Date("2027-01-20T12:00:00Z");
  const teste = (expira: string, origem = "cadastro") => ({ origem, expiraEm: new Date(expira), encerradoEm: null });
  // Issue #35: acabado o teste, a empresa volta ao Gratuito funcionando (o modo leitura saiu).
  assert.equal(emModoLeitura({ contratado: "free", assinaturaValendo: false, testes: [teste("2027-01-15")], agora }), false, "volta ao Gratuito, sem modo leitura");
  assert.equal(emModoLeitura({ contratado: "free", assinaturaValendo: false, testes: [teste("2027-01-25")], agora }), false, "ainda no teste");
  assert.equal(emModoLeitura({ contratado: "free", assinaturaValendo: true, testes: [teste("2027-01-15")], agora }), false, "assinou");
  assert.equal(emModoLeitura({ contratado: "free", assinaturaValendo: false, testes: [], agora }), false, "Gratuito antigo: não quebra");
  assert.equal(emModoLeitura({ contratado: "free", assinaturaValendo: false, testes: [teste("2027-01-15", "manual")], agora }), false, "teste manual não conta");
  assert.equal(emModoLeitura({ contratado: "business", assinaturaValendo: false, testes: [teste("2027-01-15")], agora }), false, "plano pago à mão");
  assert.ok(liberadoNaLeitura("GET", "/api/leads") && liberadoNaLeitura("POST", "/api/plano/assinar") && liberadoNaLeitura("POST", "/api/cobranca/pix"));
  assert.ok(!liberadoNaLeitura("POST", "/api/leads") && !liberadoNaLeitura("DELETE", "/api/leads/3"));
});

test("preço de fundador no Custom: é o total do mês e respeita o piso, max(piso, trava)", () => {
  const agora = new Date("2027-01-10");
  const trava = { plano: "personalizado" as const, mensal: 300, motivo: "fundador", aprovadoPor: "Leandro", em: "2026-12-26", ate: null };
  // trava abaixo do piso (gravada antes de o piso subir): vale o piso
  assert.deepEqual(precoMensalComTrava("personalizado", 590, trava, agora, 347), { mensal: 347, travado: true });
  // trava entre o piso e o total montado: vale a trava (total do mês, não só a base)
  assert.deepEqual(precoMensalComTrava("personalizado", 590, { ...trava, mensal: 450 }, agora, 347), { mensal: 450, travado: true });
  // nunca acima do total da tabela
  assert.deepEqual(precoMensalComTrava("personalizado", 400, { ...trava, mensal: 450 }, agora, 347), { mensal: 400, travado: true });
  // ao travar: abaixo do piso é recusado com a explicação
  const r = lerPrecoTravado({ plano: "personalizado", mensal: "300", motivo: "x" }, 347);
  assert.equal(r.ok, false); assert.match((r as { erro: string }).erro, /total do mês.*piso/);
  assert.equal(lerPrecoTravado({ plano: "personalizado", mensal: "347", motivo: "x" }, 347).ok, true);
  // os planos fechados não têm piso: a trava vale como está
  assert.deepEqual(precoMensalComTrava("pro", 397, { ...trava, plano: "pro", mensal: 297 }, agora, 347), { mensal: 297, travado: true });
});

test("implantação de R$ 1.497 uma vez só: não volta ao trocar módulos/ciclo nem ao reassinar", () => {
  const primeira = implantacaoDoPacote({ plano: "personalizado", ciclo: "mensal", jaFeita: implantacaoJaFeita({ assinaturaViva: false, registroAnterior: null }) });
  assert.equal(primeira.cobrar, 1497, "a primeira assinatura cobra");
  // trocar módulos ou ciclo numa assinatura viva
  for (const ciclo of ["mensal", "anual"] as const) {
    const troca = implantacaoDoPacote({ plano: "personalizado", ciclo, jaFeita: implantacaoJaFeita({ assinaturaViva: true, registroAnterior: primeira }) });
    assert.equal(troca.cobrar, 0, `troca para ${ciclo}`);
  }
  // reassinar depois de cancelar: a assinatura de antes registrou a implantação (cobrada ou abatida no anual)
  for (const anterior of [primeira, { ...primeira, abatida: true, cobrar: 0 }]) {
    const de_novo = implantacaoDoPacote({ plano: "personalizado", ciclo: "mensal", jaFeita: implantacaoJaFeita({ assinaturaViva: false, registroAnterior: anterior }) });
    assert.equal(de_novo.cobrar, 0, "reassinar");
  }
  // quem nunca teve Custom (registro sem implantação) paga na primeira vez
  assert.equal(implantacaoJaFeita({ assinaturaViva: false, registroAnterior: { tem: false } }), false);
});
