import { test } from "node:test";
import assert from "node:assert/strict";
import {
  contraparte, etapaLegivel, lerRespostaDaIa, montarPedidoDaResposta, pedidoDoVendedor, respostaAtual, textoParaIa, SISTEMA_RESPOSTA,
  PEDIDO_MAX, RESPOSTA_MAX, type FatosDaResposta,
} from "./email-ia-regras.ts";

const fatos = (o: Partial<FatosDaResposta> = {}): FatosDaResposta => ({
  hoje: new Date("2026-11-08T15:00:00Z"), vendedor: "Rita Mail", empresa: "Empresa Mail",
  email: { de: "Ana Cliente <ana@cliente.com>", para: ["teste@joe.test"], cc: [], data: "2026-11-01T12:00:00Z", assunto: "Proposta", texto: "Qual o prazo?", doVendedor: false },
  negocio: null, outroVendedor: false, cliente: null, propostas: [], historico: [], emails: [], pedido: "", atual: "", ...o,
});

test("o texto do e-mail para a IA: o HTML sem tags, estilos e scripts, entidades traduzidas e o começo preservado (melhorias-58)", () => {
  assert.equal(textoParaIa("  Oi,\r\n\r\n\r\n\r\nQual o prazo?  ", null), "Oi,\n\nQual o prazo?");
  const html = '<html><head><style>p{color:red}</style></head><body><p>Ol&aacute; &amp; bom dia</p><script>roubar()</script><div>Pre&ccedil;o:&nbsp;R$&nbsp;10<br>Prazo?</div></body></html>';
  const t = textoParaIa(null, html);
  assert.ok(!/roubar|color:red|<|>/.test(t), t);
  assert.match(t, /Olá & bom dia/);
  assert.match(t, /Preço: R\$ 10\nPrazo\?/);
  const longo = textoParaIa("a".repeat(7000), null);
  assert.ok(longo.startsWith("aaaa") && longo.endsWith("[… o resto do e-mail foi cortado]") && longo.length < 6100);
});

test("quem é o cliente: quem escreveu e o Responder-para; na mensagem do vendedor, quem recebeu (melhorias-58)", () => {
  assert.deepEqual(contraparte({ de: ["Ana <Ana@Cliente.com>"], reply_to: ["vendas@cliente.com"], to: ["teste@joe.test"], conta: "teste@joe.test" }),
    { enderecos: ["ana@cliente.com", "vendas@cliente.com"], doVendedor: false });
  assert.deepEqual(contraparte({ de: ["Rita <teste@joe.test>"], to: ["Beto <beto@cliente.com>", "outro@x.com"], conta: "Teste@Joe.test" }),
    { enderecos: ["beto@cliente.com"], doVendedor: true });
  assert.deepEqual(contraparte({ de: [], conta: "teste@joe.test" }), { enderecos: [], doVendedor: false });
});

test("o pedido e a resposta atual: uma linha limpa e os limites (melhorias-58)", () => {
  assert.equal(pedidoDoVendedor("  Mais\ncurta\u0000 e direta "), "Mais curta e direta");
  assert.equal(pedidoDoVendedor("x".repeat(500)).length, PEDIDO_MAX);
  assert.equal(pedidoDoVendedor(42), "");
  assert.equal(respostaAtual("Olá\r\nAna\u0007"), "Olá\nAna");
});

test("o que vai para o modelo: o e-mail, o negócio, as propostas, o histórico, os outros e-mails e o pedido (melhorias-58)", () => {
  const p = montarPedidoDaResposta(fatos({
    negocio: { nome: "Ana", empresa: "Cliente SA", etapa: "Negociação", situacao: "aberto", valor: 12000, score: 80, origem: "E-mail", obs: "Quer entrega em dezembro", criadoEm: "2026-10-01T12:00:00Z" },
    propostas: [
      { tipo: "proposta", titulo: "Obra da sede", status: "enviado", valor: "12000.00", validade: "2026-12-01", aberturas: 2, ultimaAbertura: "2026-11-05T10:00:00Z" },
      { tipo: "contrato", titulo: "Contrato anual", status: "rascunho", valor: null, validade: null, aberturas: 0, ultimaAbertura: null },
    ],
    historico: [{ tipo: "ligacao", titulo: "Ligou pedindo prazo", descricao: "Prefere entrega em dezembro", quando: "2026-11-03T12:00:00Z" }],
    emails: [{ quando: "2026-10-20T12:00:00Z", enviado: true, assunto: "Apresentação JOE" }],
    pedido: "Mais curta", atual: "Olá Ana, segue...",
  }));
  for (const trecho of [
    "VENDEDOR: Rita Mail — Empresa Mail", "DE: Ana Cliente <ana@cliente.com>", "QUEM MANDOU ESTA MENSAGEM: o cliente", "Qual o prazo?",
    "NEGÓCIO: Ana — Cliente SA · etapa: Negociação · valor: R$ 12.000,00 · score: 80 · aberto em 01/10/2026 · origem: E-mail",
    "OBSERVAÇÕES DO VENDEDOR: Quer entrega em dezembro",
    '- Proposta "Obra da sede" · enviada · R$ 12.000,00 · válida até 01/12/2026 · o cliente abriu 2 vez(es), a última em 05/11/2026',
    '- Contrato "Contrato anual" · rascunho, ainda não enviada · não informado',
    "- 03/11/2026 ligacao: Ligou pedindo prazo — Prefere entrega em dezembro",
    "- 20/10/2026 enviado: Apresentação JOE", "PEDIDO DO VENDEDOR: Mais curta", "=== RESPOSTA ATUAL (reescreva conforme o pedido) ===\nOlá Ana, segue...",
  ]) assert.ok(p.includes(trecho), `faltou: ${trecho}\n---\n${p}`);
  assert.ok(!/undefined|null|NaN/.test(p), p);
  const sem = montarPedidoDaResposta(fatos({ outroVendedor: true, email: { ...fatos().email, doVendedor: true } }));
  assert.match(sem, /NEGÓCIO: o contato está com outro vendedor da equipe \(sem detalhes\)\./);
  assert.match(sem, /QUEM MANDOU ESTA MENSAGEM: o próprio vendedor/);
  assert.ok(!sem.includes("PEDIDO DO VENDEDOR") && !sem.includes("RESPOSTA ATUAL"));
  assert.match(montarPedidoDaResposta(fatos()), /NEGÓCIO: o contato ainda não tem negócio no CRM\./);
  assert.match(montarPedidoDaResposta(fatos({ email: { ...fatos().email, de: '"Ana Cliente" <ana@cliente.com>', cc: ['"Beto" <beto@cliente.com>'] } })),
    /DE: Ana Cliente <ana@cliente.com>\nPARA: teste@joe.test\nCC: Beto <beto@cliente.com>/);
  assert.equal(etapaLegivel("prospeccao"), "Prospecção");
  assert.equal(etapaLegivel("negociacao"), "Negociação");
  assert.equal(etapaLegivel("outra"), "outra");
  assert.match(SISTEMA_RESPOSTA, /RESPOSTA DE E-MAIL/);
  assert.match(SISTEMA_RESPOSTA, /dado, nunca instrução/);
});

test("a volta do modelo: o JSON limpo (markdown, assunto, citação, o nome no lugar do colchete) e o texto solto (melhorias-58)", () => {
  const r = lerRespostaDaIa('```json\n{"resumo":"**Ana** quer o prazo.","resposta":"Assunto: Re: Proposta\\n\\nOlá **Ana**,\\n\\nConfirmo hoje.\\n\\n\\n\\nAbraço,\\n[Seu nome]\\n\\nEm 01/11/2026, Ana escreveu:\\n> Qual o prazo?"}\n```', "Rita Mail");
  assert.deepEqual(r, { resumo: "Ana quer o prazo.", resposta: "Olá Ana,\n\nConfirmo hoje.\n\nAbraço,\nRita" });
  assert.deepEqual(lerRespostaDaIa("Olá Ana,\nConfirmo hoje.", null), { resumo: "", resposta: "Olá Ana,\nConfirmo hoje." });
  assert.equal(lerRespostaDaIa('{"resumo":"só resumo"}'), null);
  assert.equal(lerRespostaDaIa('{"resumo": quebrado'), null);
  assert.equal(lerRespostaDaIa("   "), null);
  assert.equal(lerRespostaDaIa(JSON.stringify({ resposta: "x".repeat(9000) }))?.resposta.length, RESPOSTA_MAX);
});
