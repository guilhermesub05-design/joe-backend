import { test } from "node:test";
import assert from "node:assert/strict";
import {
  lerValor, lerEstagio, mapearAutomatico, CAMPOS_CONTATO, CAMPOS_NEGOCIO, chavesDoContato, chaveDoNegocio,
  acharVendedor, emailValido, celula, normalizarTexto, lerData, depoisDeHoje, colunaDoEstagio,
} from "./planilha.ts";

test("valor em reais, do jeito que vem da planilha", () => {
  const casos: [unknown, number | null][] = [
    ["R$ 12.500,90", 12500.9], ["12,500.90", 12500.9], ["12500", 12500], ["1.500", 1500], ["1.500.000", 1500000],
    ["12.5", 12.5], ["12,5", 12.5], ["12,50", 12.5], ["1,500", 1500], ["R$1.234", 1234], [3500, 3500], [12.345, 12.35],
    ["", null], ["abc", null], ["-200", null], [-5, null], [null, null], ["R$ 0,00", 0],
  ];
  for (const [v, esperado] of casos) assert.equal(lerValor(v), esperado, String(v));
});

test("estágio a partir do que o outro CRM escreveu", () => {
  assert.equal(lerEstagio("Ganho"), "ganho");
  assert.equal(lerEstagio("Closed Won"), "ganho");
  assert.equal(lerEstagio("Fechado"), "ganho");
  assert.equal(lerEstagio("Proposta enviada"), "negociacao");
  assert.equal(lerEstagio("Em negociação"), "negociacao");
  assert.equal(lerEstagio("Qualificado"), "qualificado");
  assert.equal(lerEstagio("Reunião marcada"), "qualificado");
  assert.equal(lerEstagio("Prospecção"), "prospeccao");
  assert.equal(lerEstagio("Lead novo"), "prospeccao");
  assert.equal(lerEstagio("Perdido"), "perdido");
  assert.equal(lerEstagio("Venda perdida"), "perdido", "não é ganho por ter 'venda'");
  assert.equal(lerEstagio("Fechado - perdido"), "perdido", "não é ganho por ter 'fechado'");
  assert.equal(lerEstagio("Closed Lost"), "perdido");
  assert.equal(lerEstagio("Não qualificado"), "perdido", "não é qualificado");
  assert.equal(lerEstagio("???"), null);
  assert.equal(lerEstagio(""), null);
});

test("mapeamento automático das colunas de clientes", () => {
  const m = mapearAutomatico(["Razão Social", "Nome do contato", "E-mail", "Celular", "CNPJ/CPF", "Cidade", "Obs", "Vendedor"], CAMPOS_CONTATO);
  assert.deepEqual(
    [m.empresa, m.nome, m.email, m.telefone, m.documento, m.endereco, m.observacoes, m.vendedor, m.cargo, m.segmento],
    [0, 1, 2, 3, 4, 5, 6, 7, -1, -1],
  );
});

test("mapeamento: 'Nome' não rouba 'Nome fantasia' e 'Conta' não pega 'Contato'", () => {
  const m = mapearAutomatico(["Nome fantasia", "Nome", "Contato"], CAMPOS_CONTATO);
  assert.equal(m.empresa, 0);
  assert.equal(m.nome, 1);
  const n = mapearAutomatico(["Contato", "Cliente"], CAMPOS_NEGOCIO);
  assert.equal(n.nome, 0);
  assert.equal(n.empresa, 1);
});

test("mapeamento de negócios com nomes de outros CRMs", () => {
  const m = mapearAutomatico(["Company", "Deal Stage", "Amount", "Nº Telefone", "Fonte"], CAMPOS_NEGOCIO);
  assert.deepEqual([m.empresa, m.estagio, m.valor, m.telefone, m.origem, m.nome], [0, 1, 2, 3, 4, -1]);
});

test("chaves de duplicado do cliente: e-mail, telefone e empresa+nome", () => {
  assert.deepEqual(chavesDoContato({ empresa: "ACME Ltda", nome: "Ana", email: " ANA@acme.com ", telefone: "(11) 99999-0000" }),
    ["e:ana@acme.com", "t:11999990000", "n:acme ltda|ana"]);
  assert.deepEqual(chavesDoContato({ empresa: "Acme" }), ["n:acme|"]);
  assert.deepEqual(chavesDoContato({ email: "ruim", telefone: "123" }), []);
});

test("chave do negócio ignora caixa, acento e máscara; o valor separa dois negócios do mesmo cliente", () => {
  assert.equal(chaveDoNegocio({ empresa: "Açúcar SA", nome: "Zé", email: "Z@A.COM", telefone: "+55 (11) 9 8888-7777" }),
    chaveDoNegocio({ empresa: "acucar sa", nome: "ze", email: "z@a.com", telefone: "11988887777" }));
  assert.equal(chaveDoNegocio({ empresa: "A", valor: "R$ 12.500,90" }), chaveDoNegocio({ empresa: "a", valor: 12500.9 }));
  assert.notEqual(chaveDoNegocio({ empresa: "A", valor: 5000 }), chaveDoNegocio({ empresa: "A", valor: 80000 }));
});

test("data de fechamento: brasileira, ISO ou número do Excel; meio-dia de Brasília", () => {
  const iso = (v: unknown) => lerData(v)?.toISOString() ?? null;
  assert.equal(iso("15/03/2026"), "2026-03-15T15:00:00.000Z");
  assert.equal(iso("5/3/26"), "2026-03-05T15:00:00.000Z", "dia/mês na ordem brasileira");
  assert.equal(iso("15-03-2026 14:30"), "2026-03-15T15:00:00.000Z");
  assert.equal(iso("2026-03-15"), "2026-03-15T15:00:00.000Z");
  assert.equal(iso("2026-03-15T00:00:28.000Z"), "2026-03-15T15:00:00.000Z");
  assert.equal(iso(46096), "2026-03-15T15:00:00.000Z", "número de série do Excel");
  assert.equal(iso("31/02/2026"), null, "31 de fevereiro não existe");
  assert.equal(iso("03/15/2026"), null, "mês 15 não existe");
  assert.equal(iso("ontem"), null);
  assert.equal(iso(""), null);
  // 1º de março às 15h UTC é 1º de março em todo o Brasil (UTC-2 a UTC-5): cai no mês certo.
  assert.equal(lerData("01/03/2026")!.getUTCMonth(), 2);
});

test("data no futuro, no calendário de Brasília", () => {
  const agora = new Date("2026-10-02T01:00:00Z"); // 1º/10, 22h em Brasília
  assert.equal(depoisDeHoje(lerData("01/10/2026")!, agora), false, "hoje não é futuro");
  assert.equal(depoisDeHoje(lerData("02/10/2026")!, agora), true, "amanhã em Brasília é futuro, mesmo já sendo dia 2 em UTC");
  assert.equal(depoisDeHoje(lerData("30/09/2026")!, agora), false);
});

test("coluna do Kanban: a do estágio nas listas padrão; ganho e perdido nas suas", () => {
  const titulos = { prospeccao: "PROSPECT", qualificado: "FOLLOW-UP", negociacao: "REUNIÃO REALIZADA", ganho: "TAREFAS CONCLUÍDAS" };
  const padrao = [
    { id: 1, title: "COMPROMISSOS", isWon: false, isLost: false }, { id: 2, title: "PROSPECT", isWon: false, isLost: false },
    { id: 4, title: "FOLLOW-UP", isWon: false, isLost: false }, { id: 5, title: "Reunião realizada", isWon: false, isLost: false },
    { id: 6, title: "TAREFAS CONCLUÍDAS", isWon: true, isLost: false },
  ];
  assert.equal(colunaDoEstagio("prospeccao", padrao, titulos), 2, "não cai em COMPROMISSOS, a primeira");
  assert.equal(colunaDoEstagio("qualificado", padrao, titulos), 4);
  assert.equal(colunaDoEstagio("negociacao", padrao, titulos), 5, "o nome casa sem caixa nem acento");
  assert.equal(colunaDoEstagio("ganho", padrao, titulos), 6);
  assert.equal(colunaDoEstagio("perdido", padrao, titulos), null, "sem coluna de perdido, não entra");
  const proprias = [{ id: 7, title: "Ganhos", isWon: true, isLost: false }, { id: 8, title: "Entrada", isWon: false, isLost: false }, { id: 9, title: "Perdidos", isWon: false, isLost: true }];
  assert.equal(colunaDoEstagio("negociacao", proprias, titulos), 8, "listas renomeadas: a primeira aberta");
  assert.equal(colunaDoEstagio("perdido", proprias, titulos), 9);
  assert.equal(colunaDoEstagio("prospeccao", [], titulos), null, "sem listas: o Kanban encaixa depois");
});

test("campos só da gestão: Vendedor e Data de fechamento", () => {
  assert.deepEqual(CAMPOS_NEGOCIO.filter((c) => c.gestao).map((c) => c.chave).sort(), ["fechamento", "vendedor"]);
  assert.deepEqual(CAMPOS_CONTATO.filter((c) => c.gestao).map((c) => c.chave), ["vendedor"]);
  const m = mapearAutomatico(["Etapa de fechamento", "Data de fechamento", "Previsão de fechamento"], CAMPOS_NEGOCIO);
  assert.equal(m.estagio, 0);
  assert.equal(m.fechamento, 1);
});

test("vendedor da planilha: por e-mail, nome completo ou primeiro nome único", () => {
  const eq = [{ id: 1, name: "Carlos Lima", email: "carlos@x.com" }, { id: 2, name: "Ana Souza", email: null }, { id: 3, name: "Ana Paula", email: null }];
  assert.equal(acharVendedor("CARLOS@x.com", eq), 1);
  assert.equal(acharVendedor("carlos lima", eq), 1);
  assert.equal(acharVendedor("Carlos", eq), 1);
  assert.equal(acharVendedor("Ana", eq), null); // duas Anas: não adivinha
  assert.equal(acharVendedor("Ana Souza", eq), 2);
  assert.equal(acharVendedor("", eq), null);
});

test("células: aparadas, limitadas, vazias viram null; e-mail validado", () => {
  assert.equal(celula("  a   b  "), "a b");
  assert.equal(celula(""), null);
  assert.equal(celula("x".repeat(500))?.length, 300);
  assert.equal(emailValido(" A@B.CO "), "a@b.co");
  assert.equal(emailValido("sem arroba"), null);
  assert.equal(normalizarTexto("E-MAIL"), "e mail");
});
