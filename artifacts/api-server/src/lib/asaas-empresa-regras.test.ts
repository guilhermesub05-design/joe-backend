import { test } from "node:test";
import assert from "node:assert/strict";
import {
  limparChave, ambientesDaChave, documentoDoPagador, celularDoPagador, somarDias, vencimentoValido, pagamentoDoAsaas,
  situacaoDoPagamento, taxaEmCentavos, resumoDaCobranca, referenciaDaProposta, propostaDaReferencia, mensagemDoLink, cicloValido,
} from "./asaas-empresa-regras.ts";

test("a chave do Asaas: limpa (espaço e aspas), recusa o que não é chave; o ambiente sai do começo", () => {
  const k = "$aact_prod_000MzkwODA2MWY2OGM3MWRlMDU2NWM3MzJlNzZmNGZhZGY6OjNlZGU5";
  assert.equal(limparChave(`  "${k}"\n`), k);
  assert.equal(limparChave("minha senha"), null);
  assert.equal(limparChave("$aact_curta"), null);
  assert.deepEqual(ambientesDaChave(k), ["producao"]);
  assert.deepEqual(ambientesDaChave("$aact_hmlg_000abcdefghijklmnopqrstuvwxyz"), ["sandbox"]);
  assert.deepEqual(ambientesDaChave("$aact_YTU5YTE0M2M2N2I4MTliNzk0YTI5N2U5MzdjNWZmNDQ6"), ["producao", "sandbox"]);
});

test("quem paga: CPF ou CNPJ conferidos (o novo CNPJ com letras também); o celular sem o 55", () => {
  assert.deepEqual(documentoDoPagador("529.982.247-25"), { tipo: "cpf", numero: "52998224725" });
  assert.deepEqual(documentoDoPagador("11.222.333/0001-81"), { tipo: "cnpj", numero: "11222333000181" });
  assert.deepEqual(documentoDoPagador("12.ABC.345/01DE-35"), { tipo: "cnpj", numero: "12ABC34501DE35" });
  assert.equal(documentoDoPagador("111.111.111-11"), null);
  assert.equal(documentoDoPagador("11.222.333/0001-80"), null);
  assert.equal(celularDoPagador("+55 (31) 99172-7502"), "31991727502");
  assert.equal(celularDoPagador("3133334444"), "3133334444");
  assert.equal(celularDoPagador("991727502"), null);
});

test("o vencimento: N dias depois (até 60); a data pedida vale de hoje até um ano", () => {
  assert.equal(somarDias("2026-10-30", 3), "2026-11-02");
  assert.equal(somarDias("2026-12-30", 5), "2027-01-04");
  assert.equal(somarDias("2026-10-30", 999), "2026-12-29");
  assert.equal(vencimentoValido("2026-11-10", "2026-10-30"), "2026-11-10");
  assert.equal(vencimentoValido("2026-10-29", "2026-10-30"), null);
  assert.equal(vencimentoValido("2028-01-01", "2026-10-30"), null);
  assert.equal(vencimentoValido("amanhã", "2026-10-30"), null);
});

test("o pagamento do Asaas: o que importa, e a situação de cada status", () => {
  const p = pagamentoDoAsaas({ id: "pay_123", status: "RECEIVED", value: 8000, netValue: 7998.01, dueDate: "2026-11-02", paymentDate: "2026-10-31", billingType: "PIX", invoiceUrl: "https://www.asaas.com/i/123", externalReference: "joe-proposta-7" });
  assert.deepEqual(p, { id: "pay_123", status: "RECEIVED", valor: 8000, liquido: 7998.01, vencimento: "2026-11-02", pagoEm: "2026-10-31", forma: "PIX", link: "https://www.asaas.com/i/123", assinatura: null, referencia: "joe-proposta-7", apagado: false });
  assert.equal(pagamentoDoAsaas({ id: "<script>" }), null);
  assert.equal(pagamentoDoAsaas({ id: "pay_1", billingType: "UNDEFINED" })?.forma, null);
  assert.equal(situacaoDoPagamento("PENDING"), "aguardando");
  assert.equal(situacaoDoPagamento("CONFIRMED"), "paga");
  assert.equal(situacaoDoPagamento("RECEIVED_IN_CASH"), "paga");
  assert.equal(situacaoDoPagamento("OVERDUE"), "vencida");
  assert.equal(situacaoDoPagamento("REFUNDED"), "estornada");
  assert.equal(situacaoDoPagamento("RECEIVED", true), "cancelada");
  assert.equal(taxaEmCentavos(8000, 7998.01), 199);
  assert.equal(taxaEmCentavos(100, null), 0);
  assert.equal(taxaEmCentavos(100, 120), 0);
});

test("a cobrança mensal mostra o pagamento em aberto mais antigo; sem aberto, o último", () => {
  const r = resumoDaCobranca([
    { situacao: "paga", vencimento: "2026-11-02", link: "a" },
    { situacao: "aguardando", vencimento: "2026-12-02", link: "b" },
    { situacao: "aguardando", vencimento: "2027-01-02", link: "c" },
  ]);
  assert.deepEqual(r, { situacao: "aguardando", vencimento: "2026-12-02", link: "b", pagas: 1 });
  assert.deepEqual(resumoDaCobranca([{ situacao: "paga", vencimento: "2026-11-02", link: "a" }]), { situacao: "paga", vencimento: "2026-11-02", link: "a", pagas: 1 });
  assert.deepEqual(resumoDaCobranca([]), { situacao: null, vencimento: null, link: null, pagas: 0 });
});

test("a ligação com a proposta e a mensagem para o cliente", () => {
  assert.equal(propostaDaReferencia(referenciaDaProposta(42)), 42);
  assert.equal(propostaDaReferencia("outra-coisa-42"), null);
  assert.equal(cicloValido("mensal"), "mensal");
  assert.equal(cicloValido("anual"), "unica");
  const m = mensagemDoLink({ nome: "Ana Reis", titulo: "Obra da sede", contrato: false, valor: 8000, vencimento: "2026-11-02", link: "https://www.asaas.com/i/123", empresa: "Campos Engenharia", mensal: false });
  assert.match(m, /^Olá, Ana! Obrigado por aceitar a proposta "Obra da sede"\. O pagamento de R\$\s8\.000,00 \(vence em 02\/11\/2026\) pode ser feito por Pix, boleto ou cartão neste link:\nhttps:\/\/www\.asaas\.com\/i\/123\n\nCampos Engenharia$/);
  assert.match(mensagemDoLink({ nome: null, titulo: "Suporte", contrato: true, valor: 990, vencimento: null, link: "x", empresa: null, mensal: true }), /^Olá! Obrigado por aceitar o contrato "Suporte"\. A assinatura mensal é de R\$\s990,00\. A primeira fatura pode ser paga/);
});
