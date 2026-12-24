import { test } from "node:test";
import assert from "node:assert/strict";
import {
  documentoValido, efeitoDoEvento, assinaturaDoEvento, situacaoDaCobranca, proximoMes, hojeEmBrasilia, dataBr,
  instanteDaData, PRECO_MENSAL, ehPlanoPago, descricaoDaAssinatura, diasDeCalendario,
  estadoPelasCobrancas, mesclarCobranca, fimDoPeriodoPago, DESISTENCIA_DIAS, type CobrancaDaFonte,
} from "./cobranca-regras.ts";

test("CPF e CNPJ: dígito verificador conferido, pontuação ignorada", () => {
  assert.deepEqual(documentoValido("529.982.247-25"), { tipo: "cpf", digitos: "52998224725" });
  assert.deepEqual(documentoValido("11.222.333/0001-81"), { tipo: "cnpj", digitos: "11222333000181" });
  assert.equal(documentoValido("529.982.247-24"), null, "dígito errado");
  assert.equal(documentoValido("111.111.111-11"), null, "todos iguais");
  assert.equal(documentoValido("11.222.333/0001-80"), null);
  assert.equal(documentoValido("123"), null);
  assert.equal(documentoValido(undefined), null);
});

test("o que cada aviso do Asaas faz", () => {
  const p = { id: "pay_1", subscription: "sub_1", dueDate: "2026-10-03", invoiceUrl: "https://x/i/1", paymentDate: "2026-10-04" };
  assert.deepEqual(efeitoDoEvento({ event: "PAYMENT_RECEIVED", payment: p }), { acao: "pago", pagamento: "pay_1", vencimento: "2026-10-03", pagoEm: "2026-10-04" });
  assert.equal(efeitoDoEvento({ event: "PAYMENT_CONFIRMED", payment: p }).acao, "pago", "cartão: confirmado já vale");
  assert.deepEqual(efeitoDoEvento({ event: "PAYMENT_OVERDUE", payment: p }), { acao: "vencido", pagamento: "pay_1", vencimento: "2026-10-03" });
  assert.equal(efeitoDoEvento({ event: "PAYMENT_REFUNDED", payment: p }).acao, "estornado");
  assert.equal(efeitoDoEvento({ event: "PAYMENT_CHARGEBACK_REQUESTED", payment: p }).acao, "estornado");
  assert.deepEqual(efeitoDoEvento({ event: "PAYMENT_CREATED", payment: p }), { acao: "nova_cobranca", pagamento: "pay_1", vencimento: "2026-10-03", link: "https://x/i/1" });
  assert.deepEqual(efeitoDoEvento({ event: "SUBSCRIPTION_DELETED", subscription: { id: "sub_1" } }), { acao: "cancelada" });
  assert.equal(efeitoDoEvento({ event: "PAYMENT_RECEIVED", payment: { id: "pay_9" } }).acao, "ignorar", "cobrança avulsa, fora de assinatura");
  assert.equal(efeitoDoEvento({ event: "PAYMENT_BANK_SLIP_VIEWED", payment: p }).acao, "ignorar");
  assert.equal(efeitoDoEvento({ event: "PAYMENT_CHECKOUT_VIEWED", payment: p }).acao, "ignorar");
  assert.equal(efeitoDoEvento({ event: "PAYMENT_DELETED", payment: p }).acao, "conferir", "fatura excluída: conferir no Asaas");
  assert.equal(efeitoDoEvento({ event: "PAYMENT_CREDIT_CARD_CAPTURE_REFUSED", payment: p }).acao, "conferir");
  assert.equal(efeitoDoEvento({ event: "PAYMENT_DUNNING_RECEIVED", payment: p }).acao, "pago", "recebido pela negativação");
  assert.equal(efeitoDoEvento({ event: "PAYMENT_CHARGEBACK_DISPUTE", payment: p }).acao, "estornado");
  assert.equal(efeitoDoEvento({}).acao, "ignorar");
  assert.equal(assinaturaDoEvento({ payment: p }), "sub_1");
  assert.equal(assinaturaDoEvento({ subscription: { id: "sub_2" } }), "sub_2");
  assert.equal(assinaturaDoEvento({}), null);
});

test("a situação: aviso na carência, suspensão depois dela, Gratuito depois do período pago", () => {
  const vencida = instanteDaData("2026-10-01");
  const base = { status: "atrasada", vencidaDesde: vencida, planoAte: null, suspendeuEmpresa: false };
  const dia5 = situacaoDaCobranca(base, new Date("2026-10-06T15:00:00Z"), 10);
  assert.equal(dia5.suspender, false);
  assert.equal(dia5.aviso?.diasParaSuspender, 5);
  assert.equal(dia5.aviso?.suspendeEm.toISOString(), "2026-10-11T15:00:00.000Z");
  assert.equal(situacaoDaCobranca(base, new Date("2026-10-11T15:00:00Z"), 10).suspender, true, "no dia da carência, suspende");
  // "Faltam N dias" é calendário de Brasília, não depende da hora do dia.
  assert.equal(situacaoDaCobranca(base, new Date("2026-10-06T10:00:00Z"), 10).aviso?.diasParaSuspender, 5, "07h de Brasília: os mesmos 5");
  assert.equal(situacaoDaCobranca(base, new Date("2026-10-06T23:59:00Z"), 10).aviso?.diasParaSuspender, 5, "20h59 de Brasília: os mesmos 5");
  assert.equal(situacaoDaCobranca(base, new Date("2026-10-06T02:00:00Z"), 10).aviso?.diasParaSuspender, 6, "23h do dia 05 em Brasília: 6");
  const noDia = situacaoDaCobranca(base, new Date("2026-10-11T13:00:00Z"), 10);
  assert.ok(noDia.aviso?.diasParaSuspender === 0 && !noDia.suspender, "no dia, antes do meio-dia: 'hoje', ainda sem suspender");
  assert.equal(situacaoDaCobranca({ ...base, suspendeuEmpresa: true }, new Date("2026-10-20T00:00:00Z"), 10).suspender, false, "já suspensa pela cobrança: não repete");
  assert.deepEqual(situacaoDaCobranca({ ...base, status: "ativa", vencidaDesde: null }, new Date(), 10), { aviso: null, suspender: false, voltarAoGratuito: false });
  const cancelada = { status: "cancelada", vencidaDesde: null, planoAte: instanteDaData("2026-11-03"), suspendeuEmpresa: false };
  assert.equal(situacaoDaCobranca(cancelada, new Date("2026-11-02T00:00:00Z")).voltarAoGratuito, false, "ainda no período pago");
  assert.equal(situacaoDaCobranca(cancelada, new Date("2026-11-03T16:00:00Z")).voltarAoGratuito, true);
});

test("datas: o próximo mês (fim de mês incluído), hoje em Brasília, a data brasileira", () => {
  assert.equal(proximoMes("2026-10-03"), "2026-11-03");
  assert.equal(proximoMes("2026-01-31"), "2026-02-28");
  assert.equal(proximoMes("2026-12-15"), "2027-01-15");
  assert.equal(hojeEmBrasilia(new Date("2026-10-03T02:00:00Z")), "2026-10-02", "23h de Brasília ainda é o dia anterior");
  assert.equal(hojeEmBrasilia(new Date("2026-10-03T03:00:00Z")), "2026-10-03");
  assert.equal(dataBr("2026-10-03"), "03/10/2026");
  assert.equal(dataBr(instanteDaData("2026-10-03")), "03/10/2026");
  assert.equal(dataBr(null), "");
  assert.equal(diasDeCalendario(new Date("2026-10-03T03:00:00Z"), new Date("2026-10-10T15:00:00Z")), 7);
  assert.equal(diasDeCalendario(new Date("2026-10-03T23:00:00Z"), new Date("2026-10-10T15:00:00Z")), 7);
  assert.equal(diasDeCalendario(new Date("2026-12-31T15:00:00Z"), new Date("2027-01-01T15:00:00Z")), 1, "virada do ano");
});

test("preços e descrição da fatura", () => {
  assert.deepEqual(PRECO_MENSAL, { standard: 99, pro: 197, business: 297, ultra: 499, personalizado: 49 });
  assert.ok(ehPlanoPago("pro") && ehPlanoPago("standard") && ehPlanoPago("business") && ehPlanoPago("ultra") && ehPlanoPago("personalizado"));
  assert.ok(!ehPlanoPago("free") && !ehPlanoPago("PRO") && !ehPlanoPago("enterprise") && !ehPlanoPago("toString"));
  assert.equal(descricaoDaAssinatura("pro", "Acme"), "JOE — plano Pro (Acme)");
});

// ── O estado pela fonte ────────────────────────────────────────────────────
const cob = (id: string, status: string, dueDate: string, extra: Partial<CobrancaDaFonte> = {}): CobrancaDaFonte =>
  ({ id, status, dueDate, value: 199, invoiceUrl: `https://x/i/${id}`, ...extra });
const nova = { status: "pendente", vencidaDesde: null, proximoVencimento: "2026-10-03" };
const AGORA = new Date("2026-10-05T15:00:00Z");

test("pela fonte: assinou e ainda não pagou — pendente, com o link da fatura em aberto", () => {
  const e = estadoPelasCobrancas([cob("p1", "PENDING", "2026-10-03")], nova, AGORA);
  assert.deepEqual([e.status, e.linkPagamento, e.proximoVencimento, e.vencidaDesde, e.desistir], ["pendente", "https://x/i/p1", "2026-10-03", null, false]);
});

test("pela fonte: pagou — ativa, próximo vencimento um mês depois, sem link; a fatura seguinte em aberto vira o link", () => {
  const e = estadoPelasCobrancas([cob("p1", "RECEIVED", "2026-10-03", { paymentDate: "2026-10-04" })], nova, AGORA);
  assert.deepEqual([e.status, e.linkPagamento, e.proximoVencimento], ["ativa", null, "2026-11-03"]);
  assert.equal(e.ultimoPagamentoEm?.toISOString(), "2026-10-04T15:00:00.000Z");
  const comA2 = estadoPelasCobrancas([cob("p1", "CONFIRMED", "2026-10-03"), cob("p2", "PENDING", "2026-11-03")], nova, AGORA);
  assert.deepEqual([comA2.status, comA2.linkPagamento, comA2.proximoVencimento], ["ativa", "https://x/i/p2", "2026-11-03"], "cartão confirmado já vale");
});

test("pela fonte: primeira fatura vencida sem nunca ter pago — continua pendente (nada a suspender), com o link da vencida", () => {
  const e = estadoPelasCobrancas([cob("p1", "OVERDUE", "2026-10-03")], nova, AGORA);
  assert.deepEqual([e.status, e.vencidaDesde, e.linkPagamento, e.desistir], ["pendente", null, "https://x/i/p1", false]);
  const tarde = new Date(instanteDaData("2026-10-03").getTime() + DESISTENCIA_DIAS * 86_400_000);
  assert.equal(estadoPelasCobrancas([cob("p1", "OVERDUE", "2026-10-03")], nova, tarde).desistir, true, `${DESISTENCIA_DIAS} dias sem o primeiro pagamento: desistir`);
});

test("pela fonte: duas faturas vencidas, paga só a mais velha — continua atrasada, desde a data de antes", () => {
  const ativa = { status: "ativa", vencidaDesde: null, proximoVencimento: "2026-11-03" };
  const lista = [cob("p1", "RECEIVED", "2026-10-03"), cob("p2", "OVERDUE", "2026-11-03"), cob("p3", "OVERDUE", "2026-12-03")];
  const e = estadoPelasCobrancas(lista, ativa, new Date("2026-12-10T15:00:00Z"));
  assert.deepEqual([e.status, e.vencidaDesde?.toISOString(), e.linkPagamento, e.motivo], ["atrasada", "2026-11-03T15:00:00.000Z", "https://x/i/p2", "vencida"]);
  const pagouAVelha = [cob("p1", "RECEIVED", "2026-10-03"), cob("p2", "RECEIVED", "2026-11-03"), cob("p3", "OVERDUE", "2026-12-03")];
  const d = estadoPelasCobrancas(pagouAVelha, { status: "atrasada", vencidaDesde: e.vencidaDesde, proximoVencimento: "2026-11-03" }, new Date("2026-12-11T15:00:00Z"));
  assert.deepEqual([d.status, d.vencidaDesde?.toISOString(), d.linkPagamento], ["atrasada", "2026-11-03T15:00:00.000Z", "https://x/i/p3"]);
  const tudoPago = estadoPelasCobrancas(pagouAVelha.map((c) => ({ ...c, status: "RECEIVED" })), { status: "atrasada", vencidaDesde: e.vencidaDesde, proximoVencimento: "2026-11-03" }, AGORA);
  assert.deepEqual([tudoPago.status, tudoPago.vencidaDesde, tudoPago.proximoVencimento], ["ativa", null, "2027-01-03"]);
});

test("pela fonte: contestação (chargeback) atrasa a partir de quando aparece; estorno feito pelo JOE não suspende ninguém", () => {
  const ativa = { status: "ativa", vencidaDesde: null, proximoVencimento: "2026-11-03" };
  const c = estadoPelasCobrancas([cob("p1", "CHARGEBACK_REQUESTED", "2026-08-03"), cob("p2", "RECEIVED", "2026-09-03")], ativa, AGORA);
  assert.deepEqual([c.status, c.motivo, c.vencidaDesde?.toISOString()], ["atrasada", "contestada", AGORA.toISOString()]);
  const depois = estadoPelasCobrancas([cob("p1", "CHARGEBACK_DISPUTE", "2026-08-03")], { status: "atrasada", vencidaDesde: AGORA, proximoVencimento: null }, new Date("2026-10-20T00:00:00Z"));
  assert.equal(depois.vencidaDesde?.toISOString(), AGORA.toISOString(), "a carência não recomeça a cada conferência");
  const estorno = estadoPelasCobrancas([cob("p1", "REFUNDED", "2026-10-03")], ativa, AGORA);
  assert.equal(estorno.status, "ativa");
});

test("pela fonte: excluídas e sem data não contam", () => {
  const e = estadoPelasCobrancas([cob("p1", "OVERDUE", "2026-10-01", { deleted: true }), cob("p2", "OVERDUE", ""), cob("p3", "PENDING", "2026-10-03")], nova, AGORA);
  assert.deepEqual([e.status, e.linkPagamento], ["pendente", "https://x/i/p3"]);
});

test("mesclar o aviso com a lista: vale a versão mais adiantada de cada cobrança", () => {
  const lista = [cob("p1", "PENDING", "2026-10-03")];
  assert.equal(mesclarCobranca(lista, cob("p1", "RECEIVED", "2026-10-03"))[0]!.status, "RECEIVED", "a consulta veio um instante atrasada");
  assert.equal(mesclarCobranca([cob("p1", "RECEIVED", "2026-10-03")], cob("p1", "OVERDUE", "2026-10-03"))[0]!.status, "RECEIVED", "aviso de vencida atrasado não desfaz o pagamento");
  assert.equal(mesclarCobranca(lista, cob("p9", "OVERDUE", "2026-09-03")).length, 2, "cobrança que a lista ainda não trouxe");
  assert.equal(mesclarCobranca(lista, cob("p1", "PENDING", "2026-10-03", { deleted: true })).length, 0, "excluída");
  assert.equal(mesclarCobranca(lista, null), lista);
});

test("cancelou: até quando vale o plano pago", () => {
  assert.equal(fimDoPeriodoPago("ativa", "2026-11-03", AGORA)?.toISOString(), "2026-11-03T15:00:00.000Z");
  assert.equal(fimDoPeriodoPago("ativa", "2026-10-01", AGORA)?.toISOString(), AGORA.toISOString(), "vencimento já passou: acaba agora");
  assert.equal(fimDoPeriodoPago("atrasada", "2026-11-03", AGORA)?.toISOString(), AGORA.toISOString());
  assert.equal(fimDoPeriodoPago("pendente", "2026-10-03", AGORA), null, "nunca pagou: o plano da empresa não é da cobrança");
});

// ── O anual e os vendedores avulsos (venda de licenças, item 6) ─────────────
import {
  valorDoPacote, mensalEquivalente, precoNoCiclo, economiaDoAnual, lerAvulsos, avulsosMinimos, avulsosQueValem, vendeAvulsos,
  PLANOS_COM_AVULSOS, PRECO_VENDEDOR_AVULSO, MESES_PAGOS_NO_ANUAL, proximoAno, proximoVencimentoNoCiclo, mudancaDaAssinatura,
  confereMinimoDeAvulsos, datasDaTrocaDeCiclo, faturasDaTroca, textoDoPacote, ehCiclo, MOTIVO_DO_SUPORTE, MOTIVO_DO_ATRASO,
  lerModulos, tokensDosModulos, recursosDosModulos, textoDosModulos, planoDaLicenca, precoNovoDaAssinatura, valorDosModulos,
} from "./cobranca-regras.ts";
import { COTAS } from "./plano-regras.ts";

test("anual: 12 meses pelo preço de 10; o avulso também; o equivalente por mês para o MRR", () => {
  assert.equal(MESES_PAGOS_NO_ANUAL, 10);
  assert.equal(PRECO_VENDEDOR_AVULSO, 29);
  assert.equal(precoNoCiclo(199, "anual"), 1990);
  assert.equal(precoNoCiclo(199, "mensal"), 199);
  assert.equal(economiaDoAnual(499), 998);
  assert.equal(valorDoPacote({ plano: "standard", ciclo: "mensal", avulsos: 0 }), 99);
  assert.equal(valorDoPacote({ plano: "standard", ciclo: "mensal", avulsos: 3 }), 99 + 87);
  assert.equal(valorDoPacote({ plano: "standard", ciclo: "anual", avulsos: 2 }), 990 + 580);
  assert.equal(valorDoPacote({ plano: "pro", ciclo: "anual", avulsos: 5 }), 1970 + 5 * 290, "melhorias-54: o Pro (15 lugares) vende avulso");
  assert.equal(valorDoPacote({ plano: "business", ciclo: "anual", avulsos: 5 }), 2970, "o Business não vende avulso (já é ilimitado)");
  assert.equal(valorDoPacote({ plano: "ultra", ciclo: "mensal", avulsos: 0 }), 499);
  assert.equal(mensalEquivalente(1990, "anual"), 165.83);
  assert.equal(mensalEquivalente(286, "mensal"), 286);
  assert.equal(mensalEquivalente(Number.NaN, "mensal"), 0);
  assert.ok(ehCiclo("anual") && ehCiclo("mensal") && !ehCiclo("ANUAL") && !ehCiclo(undefined));
  assert.equal(textoDoPacote({ plano: "standard", ciclo: "anual", avulsos: 2 }), "Standard anual + 2 vendedores avulsos (R$ 1.570/ano)");
  assert.equal(textoDoPacote({ plano: "business", ciclo: "mensal", avulsos: 4 }), "Business mensal (R$ 297/mês)");
  assert.equal(textoDoPacote({ plano: "pro", ciclo: "mensal", avulsos: 4 }), "Pro mensal + 4 vendedores avulsos (R$ 313/mês)");
  assert.equal(descricaoDaAssinatura("standard", "Acme", "anual", 1), "JOE — plano Standard anual + 1 vendedor avulso (Acme)");
  assert.equal(descricaoDaAssinatura("business", "Acme", "mensal", 3), "JOE — plano Business (Acme)");
});

test("avulso só no plano que limita vendedores (confere com as cotas)", () => {
  for (const p of ["standard", "pro", "business", "ultra"] as const) assert.equal(PLANOS_COM_AVULSOS.includes(p), COTAS[p].vendedores !== null, p);
  assert.ok(vendeAvulsos("standard") && vendeAvulsos("pro") && !vendeAvulsos("business") && !vendeAvulsos("ultra") && !vendeAvulsos("free"));
});

test("avulsos: o pedido lido, o mínimo que a Equipe pede e os que valem agora", () => {
  assert.equal(lerAvulsos(undefined), 0);
  assert.equal(lerAvulsos(""), 0);
  assert.equal(lerAvulsos("3"), 3);
  assert.equal(lerAvulsos(200), 200);
  assert.equal(lerAvulsos(201), null);
  assert.equal(lerAvulsos(-1), null);
  assert.equal(lerAvulsos(1.5), null);
  assert.equal(lerAvulsos("dois"), null);
  assert.equal(avulsosMinimos(20, 15), 5);
  assert.equal(avulsosMinimos(10, 15), 0);
  assert.equal(avulsosMinimos(40, null), 0, "plano sem limite não pede avulso");
  const agora = new Date("2026-10-23T15:00:00Z");
  const a = (status: string, extra: Record<string, unknown> = {}) => ({ plano: "standard", status, planoAte: null, vendedoresExtras: 2, ...extra });
  assert.equal(avulsosQueValem(a("ativa"), agora), 2);
  assert.equal(avulsosQueValem(a("atrasada"), agora), 2, "na carência continua valendo");
  assert.equal(avulsosQueValem(a("pendente"), agora), 0, "antes do 1º pagamento o plano nem vale");
  assert.equal(avulsosQueValem(a("cancelada", { planoAte: new Date("2026-11-01T15:00:00Z") }), agora), 2, "até o fim do período pago");
  assert.equal(avulsosQueValem(a("cancelada", { planoAte: new Date("2026-10-01T15:00:00Z") }), agora), 0);
  assert.equal(avulsosQueValem(a("ativa", { plano: "business" }), agora), 0);
  assert.equal(avulsosQueValem(null, agora), 0);
});

test("datas do ciclo: um ano depois (29/02 vira 28/02); o próximo vencimento pela fonte respeita o ciclo", () => {
  assert.equal(proximoAno("2026-10-23"), "2027-10-23");
  assert.equal(proximoAno("2028-02-29"), "2029-02-28");
  assert.equal(proximoVencimentoNoCiclo("2026-01-31", "mensal"), "2026-02-28");
  assert.equal(proximoVencimentoNoCiclo("2026-01-31", "anual"), "2027-01-31");
  const e = estadoPelasCobrancas([cob("p1", "RECEIVED", "2026-10-03")], nova, AGORA, "anual");
  assert.equal(e.status, "ativa");
  assert.equal(e.proximoVencimento, "2027-10-03");
});

test("a mudança pedida: nova, igual, na hora (mensal), pelo Suporte (anual no meio do ano), recusada em atraso", () => {
  const viva = (o: Record<string, unknown> = {}) => ({ plano: "standard", ciclo: "mensal", avulsos: 0, status: "ativa", viva: true, ...o });
  assert.deepEqual(mudancaDaAssinatura(null, { plano: "pro", ciclo: "anual", avulsos: 0 }), { tipo: "nova" });
  assert.deepEqual(mudancaDaAssinatura(viva({ viva: false }), { plano: "pro", ciclo: "anual", avulsos: 0 }), { tipo: "nova" });
  assert.deepEqual(mudancaDaAssinatura(viva(), { plano: "standard", ciclo: "mensal", avulsos: 0 }), { tipo: "igual" });
  assert.deepEqual(mudancaDaAssinatura(viva({ plano: "business", avulsos: 3 }), { plano: "business", ciclo: "mensal", avulsos: 0 }), { tipo: "igual" }, "avulso no Business não conta");
  assert.deepEqual(mudancaDaAssinatura(viva(), { plano: "standard", ciclo: "mensal", avulsos: 2 }), { tipo: "alterar", plano: false, ciclo: false, avulsos: true });
  assert.deepEqual(mudancaDaAssinatura(viva(), { plano: "pro", ciclo: "anual", avulsos: 0 }), { tipo: "alterar", plano: true, ciclo: true, avulsos: false });
  assert.deepEqual(mudancaDaAssinatura(viva({ ciclo: "anual" }), { plano: "standard", ciclo: "mensal", avulsos: 0 }), { tipo: "alterar", plano: false, ciclo: true, avulsos: false }, "do anual para o mensal: vale na renovação");
  assert.deepEqual(mudancaDaAssinatura(viva({ ciclo: "anual" }), { plano: "standard", ciclo: "anual", avulsos: 1 }), { tipo: "suporte", motivo: MOTIVO_DO_SUPORTE });
  assert.deepEqual(mudancaDaAssinatura(viva({ ciclo: "anual" }), { plano: "pro", ciclo: "anual", avulsos: 0 }), { tipo: "suporte", motivo: MOTIVO_DO_SUPORTE });
  assert.deepEqual(mudancaDaAssinatura(viva({ status: "atrasada" }), { plano: "standard", ciclo: "anual", avulsos: 0 }), { tipo: "recusa", motivo: MOTIVO_DO_ATRASO });
  assert.deepEqual(mudancaDaAssinatura(viva({ status: "atrasada" }), { plano: "standard", ciclo: "mensal", avulsos: 1 }), { tipo: "alterar", plano: false, ciclo: false, avulsos: true }, "avulso a mais em atraso: vem na fatura em aberto");
  // O mínimo de avulsos: na assinatura nova, na troca de plano e ao tirar avulsos — só mudar o ciclo não pede.
  assert.equal(confereMinimoDeAvulsos({ tipo: "nova" }, 0, 0), true);
  assert.equal(confereMinimoDeAvulsos({ tipo: "alterar", plano: true, ciclo: false, avulsos: false }, 0, 0), true);
  assert.equal(confereMinimoDeAvulsos({ tipo: "alterar", plano: false, ciclo: false, avulsos: true }, 3, 2), true);
  assert.equal(confereMinimoDeAvulsos({ tipo: "alterar", plano: false, ciclo: false, avulsos: true }, 2, 3), false);
  assert.equal(confereMinimoDeAvulsos({ tipo: "alterar", plano: false, ciclo: true, avulsos: false }, 0, 0), false);
});

test("trocar o ciclo: a fatura em aberto vira a primeira do ciclo novo; sem ela, o fim do período pago (nunca antes de hoje)", () => {
  assert.deepEqual(datasDaTrocaDeCiclo({ faturaEmAberto: "2026-11-03", fimDoPago: "2026-11-03", hoje: "2026-10-23", novo: "anual" }), { primeira: "2026-11-03", nextDueDate: "2027-11-03" });
  assert.deepEqual(datasDaTrocaDeCiclo({ faturaEmAberto: null, fimDoPago: "2026-11-03", hoje: "2026-10-23", novo: "anual" }), { primeira: "2026-11-03", nextDueDate: "2026-11-03" });
  assert.deepEqual(datasDaTrocaDeCiclo({ faturaEmAberto: null, fimDoPago: "2026-10-01", hoje: "2026-10-23", novo: "mensal" }), { primeira: "2026-10-23", nextDueDate: "2026-10-23" });
  assert.deepEqual(datasDaTrocaDeCiclo({ faturaEmAberto: "2027-10-03", fimDoPago: null, hoje: "2026-10-23", novo: "mensal" }), { primeira: "2027-10-03", nextDueDate: "2027-11-03" });
  assert.deepEqual(faturasDaTroca([cob("a", "RECEIVED", "2026-10-03"), cob("b", "PENDING", "2026-12-03"), cob("c", "PENDING", "2026-11-03"), cob("d", "PENDING", "2026-11-01", { deleted: true })]), { emAberto: "2026-11-03", vencida: false });
  assert.deepEqual(faturasDaTroca([cob("a", "OVERDUE", "2026-10-03")]), { emAberto: null, vencida: true });
});

// ── melhorias-51: o Business, o Personalizado e o preço novo de quem já assinava ──
test("o Personalizado: base de R$ 49 + os módulos, e os avulsos por cima dos 5 vendedores", () => {
  const p = (modulos: Record<string, unknown>, avulsos = 0, ciclo: "mensal" | "anual" = "mensal") =>
    valorDoPacote({ plano: "personalizado", ciclo, avulsos, modulos: modulos as never });
  assert.equal(p({}), 49);
  assert.equal(p({ precificacao: 1 }), 49 + 49);
  // melhorias-101: o JOE não vende tokens — o Pacote de IA de uma assinatura antiga não é cobrado.
  assert.equal(p({ precificacao: 1, agente: 1, ia: 2 }), 49 + 49 + 79);
  assert.equal(p({ agente: 1 }, 2), 49 + 79 + 58, "vendedor avulso: R$ 29 cada");
  assert.equal(p({ agente: 1 }, 0, "anual"), (49 + 79) * 10, "o anual: 12 meses pelo preço de 10, módulos inclusive");
  // Os módulos só valem no Personalizado: no Standard, o pedido é ignorado.
  assert.equal(valorDoPacote({ plano: "standard", ciclo: "mensal", avulsos: 0, modulos: { agente: 1 } }), 99);
  assert.ok(vendeAvulsos("personalizado") && !vendeAvulsos("business"));
});

test("os módulos pedidos: só os que existem, dentro do máximo", () => {
  // Os nomes da melhorias-51 viram os novos (a chave do recurso).
  assert.deepEqual(lerModulos({ precificacao: true, agente: false }), { produtos: 1 });
  // melhorias-101: o Pacote de IA saiu da venda — o pedido novo com ele não vale; o que a assinatura já guarda, sim.
  assert.equal(lerModulos({ precificacao: true, ia: 3 }), null);
  assert.deepEqual(lerModulos({ precificacao: true, agente: false, ia: 3 }, false), { produtos: 1, ia: 3 });
  assert.deepEqual(lerModulos(undefined), {});
  assert.equal(lerModulos({ ia: 11 }), null);
  assert.equal(lerModulos({ precificacao: 2 }), null);
  assert.equal(lerModulos({ foguete: 1 }), null, "item fora do catálogo: pedido inválido");
  assert.deepEqual(lerModulos({ carteira: 1, dashboard: 1 }, false), { carteira: 1, dashboard: 1 });
  assert.deepEqual(lerModulos({ "item que saiu": 1, dashboard: 1 }, false), { dashboard: 1 }, "o que a assinatura já guarda continua; nome torto, não");
  // melhorias-54: cada funcionalidade avulsa; o requisito vem junto e o incluído sai.
  assert.deepEqual(lerModulos({ copilot_vivo: 1 }), { copilot_vivo: 1, copilot: 1 });
  assert.deepEqual(lerModulos({ contratos: 1, governanca: 1 }), { contratos: 1, governanca: 1, propostas: 1, financeiro: 1 });
  assert.deepEqual(lerModulos({ agente: 1, whatsapp: 1 }), { funil: 1 }, "o Agente já traz o Disparo por WhatsApp");
  assert.equal(valorDosModulos({ funil: 1, dashboard: 1, ia: 2 }), 79 + 19);
  assert.equal(valorDosModulos({ agente: 1 }), 79, "o nome antigo vale o mesmo");
  assert.equal(lerModulos([1]), null);
  assert.equal(lerModulos({ ia: 1.5 }), null);
  assert.equal(tokensDosModulos({ ia: 3 }), 3_000_000);
  assert.deepEqual(recursosDosModulos({ precificacao: 1, agente: 1 }), ["produtos", "funil", "whatsapp"]);
  assert.deepEqual(recursosDosModulos({ dashboard: 1, carteira: 1, ia: 1 }), ["dashboard", "carteira"]);
  assert.equal(textoDosModulos({ precificacao: 1, ia: 2 }), "Precificação Dinâmica + 2 pacotes de IA");
  assert.equal(descricaoDaAssinatura("personalizado", "Acme", "mensal", 1, { agente: 1 }), "JOE — plano Personalizado com Agente WhatsApp + 1 vendedor avulso (Acme)");
  assert.equal(planoDaLicenca("personalizado"), "free");
  assert.equal(planoDaLicenca("business"), "business");
});

test("trocar os módulos do Personalizado é mudança (no anual, pelo Suporte)", () => {
  const atual = { plano: "personalizado", ciclo: "mensal", avulsos: 0, status: "ativa", viva: true, modulos: { precificacao: 1 } };
  assert.equal(mudancaDaAssinatura(atual, { plano: "personalizado", ciclo: "mensal", avulsos: 0, modulos: { precificacao: 1 } }).tipo, "igual");
  assert.deepEqual(mudancaDaAssinatura(atual, { plano: "personalizado", ciclo: "mensal", avulsos: 0, modulos: { precificacao: 1, ia: 1 } }),
    { tipo: "alterar", plano: false, ciclo: false, avulsos: true });
  assert.equal(mudancaDaAssinatura({ ...atual, ciclo: "anual" }, { plano: "personalizado", ciclo: "anual", avulsos: 0, modulos: { agente: 1 } }).tipo, "suporte");
});

test("quem assinava pelo preço de tabela antigo passa ao novo; valor fora da tabela fica", () => {
  assert.deepEqual(precoNovoDaAssinatura({ plano: "standard", ciclo: "mensal", avulsos: 0, valor: 199 }), { antes: 199, depois: 99 });
  assert.deepEqual(precoNovoDaAssinatura({ plano: "pro", ciclo: "mensal", avulsos: 0, valor: 499 }), { antes: 499, depois: 197 });
  assert.deepEqual(precoNovoDaAssinatura({ plano: "standard", ciclo: "mensal", avulsos: 2, valor: 199 + 58 }), { antes: 257, depois: 157 });
  assert.deepEqual(precoNovoDaAssinatura({ plano: "standard", ciclo: "anual", avulsos: 1, valor: 1990 + 290 }), { antes: 2280, depois: 1280 });
  assert.deepEqual(precoNovoDaAssinatura({ plano: "pro", ciclo: "anual", avulsos: 0, valor: 4990 }), { antes: 4990, depois: 1970 });
  assert.equal(precoNovoDaAssinatura({ plano: "pro", ciclo: "mensal", avulsos: 0, valor: 450 }), null, "desconto combinado: fica");
  assert.equal(precoNovoDaAssinatura({ plano: "standard", ciclo: "mensal", avulsos: 0, valor: 99 }), null, "já no preço novo");
  assert.equal(precoNovoDaAssinatura({ plano: "business", ciclo: "mensal", avulsos: 0, valor: 297 }), null);
});
