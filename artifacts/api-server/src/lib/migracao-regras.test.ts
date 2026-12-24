import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CAMPOS_CONTATO, CAMPOS_NEGOCIO, camposDo, combinarColunas, formatoDasDatas, lerDataHistorica, lerMotivoPerda,
  tipoDaEtapa, colunaSugerida, normalizarContato, normalizarNegocio, chavesDoContato, chavesDoNegocio, mesclar,
  linhaDoHubspot, etapasDosPipelines, chaveDaEtapa, tituloDeColuna, contatoAssociado, type EtapaResolvida,
} from "./migracao-regras.ts";

const AGORA = new Date("2026-10-16T15:00:00Z");

test("De → Para: a exportação de contatos do HubSpot (inglês) cai inteira no lugar", () => {
  const cab = ["Record ID", "First Name", "Last Name", "Email", "Phone Number", "Mobile Phone Number", "Company Name", "Job Title", "City", "State/Region", "Create Date", "Contact owner", "Lifecycle Stage"];
  assert.deepEqual(combinarColunas(cab, CAMPOS_CONTATO), ["externo_id", "nome", "sobrenome", "email", "telefone", "telefone2", "empresa", "cargo", "cidade", "uf", "criado_em", "vendedor", null]);
});

test("De → Para: a exportação de negócios do HubSpot em português", () => {
  const cab = ["ID do registro", "Nome do negócio", "Etapa do negócio", "Data de fechamento", "Proprietário do negócio", "Valor", "Data de criação", "Pipeline", "Empresa associada", "Contato associado", "Motivo da perda"];
  assert.deepEqual(combinarColunas(cab, CAMPOS_NEGOCIO), ["externo_id", "negocio", "estagio", "fechamento", "vendedor", "valor", "criado_em", null, "empresa", "nome", "motivo_perda"]);
});

test("De → Para: a planilha brasileira de sempre, e cada campo em uma coluna só", () => {
  const cab = ["Razão Social", "Nome do contato", "E-mail", "Celular", "CNPJ", "Responsável comercial", "Telefone"];
  const m = combinarColunas(cab, CAMPOS_CONTATO);
  assert.equal(m[0], "empresa"); assert.equal(m[1], "nome"); assert.equal(m[2], "email"); assert.equal(m[4], "documento"); assert.equal(m[5], "vendedor");
  // "Telefone" é o principal; o celular vira o alternativo.
  assert.equal(m[6], "telefone"); assert.equal(m[3], "telefone2");
  assert.equal(new Set(m.filter(Boolean)).size, m.filter(Boolean).length);
});

test("o vendedor não vê os campos da gestão (dono e data de venda)", () => {
  assert.ok(camposDo("negocios", true).some((c) => c.chave === "fechamento"));
  assert.ok(!camposDo("negocios", false).some((c) => c.chave === "fechamento" || c.chave === "vendedor"));
});

test("datas: dia/mês ou mês/dia pela coluna inteira", () => {
  assert.equal(formatoDasDatas(["03/25/2024", "04/01/2024"]), "mdy");
  assert.equal(formatoDasDatas(["25/03/2024", "01/04/2024"]), "dmy");
  assert.equal(formatoDasDatas(["01/04/2024", ""]), "dmy");
});

test("datas: o instante exato do HubSpot, o dia de planilha, e o que não vale", () => {
  assert.equal(lerDataHistorica("2023-05-04T01:30:00Z", "dmy", AGORA)?.toISOString(), "2023-05-04T01:30:00.000Z");
  assert.equal(lerDataHistorica("2023-05-04T01:30:00.123+00:00", "dmy", AGORA)?.toISOString(), "2023-05-04T01:30:00.123Z");
  assert.equal(lerDataHistorica("2023-05-04", "dmy", AGORA)?.toISOString(), "2023-05-04T15:00:00.000Z");
  assert.equal(lerDataHistorica("2023-05-04 13:22", "dmy", AGORA)?.toISOString(), "2023-05-04T15:00:00.000Z");
  assert.equal(lerDataHistorica("04/05/2023", "dmy", AGORA)?.toISOString(), "2023-05-04T15:00:00.000Z");
  assert.equal(lerDataHistorica("04/05/2023 1:22 PM", "mdy", AGORA)?.toISOString(), "2023-04-05T15:00:00.000Z");
  assert.equal(lerDataHistorica("1/2/23 13:22", "dmy", AGORA)?.toISOString(), "2023-02-01T15:00:00.000Z");
  assert.equal(lerDataHistorica(45000, "dmy", AGORA)?.toISOString(), "2023-03-15T15:00:00.000Z");
  assert.equal(lerDataHistorica("45000", "dmy", AGORA)?.toISOString(), "2023-03-15T15:00:00.000Z");
  assert.equal(lerDataHistorica(1683163800000, "dmy", AGORA)?.toISOString(), "2023-05-04T01:30:00.000Z");
  assert.equal(lerDataHistorica("1683163800000", "dmy", AGORA)?.toISOString(), "2023-05-04T01:30:00.000Z");
  assert.equal(lerDataHistorica("1985-01-01", "dmy", AGORA), null, "antes de 1990");
  assert.equal(lerDataHistorica("2027-01-01", "dmy", AGORA), null, "no futuro");
  assert.equal(lerDataHistorica("31/02/2024", "dmy", AGORA), null, "dia que não existe");
  assert.equal(lerDataHistorica("ontem", "dmy", AGORA), null);
  assert.equal(lerDataHistorica("", "dmy", AGORA), null);
});

test("motivo da perda: o texto livre nas categorias do gráfico, com o texto guardado", () => {
  assert.deepEqual(lerMotivoPerda("Achou caro"), { motivo: "preco", detalhe: "Achou caro" });
  assert.equal(lerMotivoPerda("Fechou com a concorrência")?.motivo, "concorrente");
  assert.equal(lerMotivoPerda("Vai decidir só no próximo ano")?.motivo, "timing");
  assert.equal(lerMotivoPerda("Não é o público")?.motivo, "sem_fit");
  assert.equal(lerMotivoPerda("Sumiu")?.motivo, "outro");
  assert.equal(lerMotivoPerda(""), null);
});

test("etapas: o que cada uma é — o id do HubSpot, a probabilidade, o nome", () => {
  assert.equal(tipoDaEtapa("closedwon"), "ganho");
  assert.equal(tipoDaEtapa("Closed Lost"), "perdido");
  assert.equal(tipoDaEtapa("Contrato assinado", { probabilidade: "1.0", fechada: "true" }), "ganho");
  assert.equal(tipoDaEtapa("Desistiu", { probabilidade: "0.0", fechada: "false" }), "perdido");
  assert.equal(tipoDaEtapa("Lead", { probabilidade: "0.0", fechada: "false" }), "aberta");
  assert.equal(tipoDaEtapa("Pré-venda", { probabilidade: "0.2" }), "aberta");
  assert.equal(tipoDaEtapa("Pré-venda"), "aberta", "sem probabilidade, \"venda\" sozinho não é ganho");
  assert.equal(tipoDaEtapa("Venda fechada"), "ganho");
  assert.equal(tipoDaEtapa("Ganho"), "ganho");
  assert.equal(tipoDaEtapa("Perdido - preço"), "perdido");
  assert.equal(tipoDaEtapa("Proposta enviada"), "aberta");
});

test("etapas: a coluna sugerida no Kanban de cada empresa", () => {
  const titulos = { prospeccao: "PROSPECT", qualificado: "FOLLOW-UP", negociacao: "REUNIÃO REALIZADA", ganho: "TAREFAS CONCLUÍDAS" };
  const colunas = [
    { id: 1, title: "PROSPECT", isWon: false, isLost: false },
    { id: 2, title: "FOLLOW-UP", isWon: false, isLost: false },
    { id: 3, title: "REUNIÃO REALIZADA", isWon: false, isLost: false },
    { id: 4, title: "TAREFAS CONCLUÍDAS", isWon: true, isLost: false },
    { id: 5, title: "PERDIDO", isWon: false, isLost: true },
  ];
  assert.equal(colunaSugerida("Qualificado para comprar", "aberta", colunas, titulos), 2);
  assert.equal(colunaSugerida("Proposta enviada", "aberta", colunas, titulos), 3);
  assert.equal(colunaSugerida("Novo lead", "aberta", colunas, titulos), 1);
  assert.equal(colunaSugerida("Follow-up", "aberta", colunas, titulos), 2, "o mesmo nome");
  assert.equal(colunaSugerida("Closed won", "ganho", colunas, titulos), 4);
  assert.equal(colunaSugerida("Closed lost", "perdido", colunas, titulos), 5);
  assert.equal(colunaSugerida("Closed lost", "perdido", colunas.slice(0, 4), titulos), null, "sem coluna de perdidos: a tela oferece criar");
  assert.equal(colunaSugerida("x", "aberta", [], titulos), null);
  // soParecida: sem nada parecido, null (a gestão cria a coluna igual à de lá) em vez da coluna de entrada.
  assert.equal(colunaSugerida("Etapa XYZ do cliente", "aberta", colunas, titulos), 1, "sem par: a coluna de entrada");
  assert.equal(colunaSugerida("Etapa XYZ do cliente", "aberta", colunas, titulos, { soParecida: true }), null);
  assert.equal(colunaSugerida("Proposta enviada", "aberta", colunas, titulos, { soParecida: true }), 3, "o estágio parecido vale");
  assert.equal(colunaSugerida("Follow-up", "aberta", colunas, titulos, { soParecida: true }), 2, "o mesmo nome vale");
  assert.equal(colunaSugerida("Closed won", "ganho", colunas, titulos, { soParecida: true }), 4);
});

const ctx = { gestao: true, formatos: {}, agora: AGORA };

test("contato: empresa de reserva, nome com sobrenome, endereço montado, avisos", () => {
  const r = normalizarContato({ nome: "Ana", sobrenome: "Souza", email: "ANA@ACME.COM.BR ", cidade: "Campinas", uf: "SP", criado_em: "2021-07-09T12:00:00Z", vendedor: "carlos@acme.com" }, ctx);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.contato.empresa, "Ana Souza", "sem empresa, o nome");
  assert.equal(r.contato.email, "ana@acme.com.br");
  assert.equal(r.contato.endereco, "Campinas/SP");
  assert.equal(r.contato.criadoEm?.toISOString(), "2021-07-09T12:00:00.000Z");
  assert.equal(r.contato.vendedor, "carlos@acme.com");
  const v = normalizarContato({ empresa: "ACME", vendedor: "carlos@acme.com", email: "não é e-mail" }, { ...ctx, gestao: false });
  assert.ok(v.ok && v.contato.vendedor === null && v.avisos.some((a) => /E-mail inválido/.test(a)));
  assert.deepEqual(normalizarContato({ cargo: "CEO" }, ctx), { ok: false, erro: "Sem empresa, nome nem e-mail." });
});

const ABERTA: EtapaResolvida = { listId: 1, tipo: "aberta", titulo: "PROSPECT" };
const GANHO: EtapaResolvida = { listId: 4, tipo: "ganho", titulo: "TAREFAS CONCLUÍDAS" };
const PERDIDO: EtapaResolvida = { listId: 5, tipo: "perdido", titulo: "PERDIDO" };
const ctxN = { ...ctx, etapas: { [chaveDaEtapa("Closed Won")]: GANHO, [chaveDaEtapa("Closed Lost")]: PERDIDO, [chaveDaEtapa("Qualified")]: ABERTA }, etapaPadrao: ABERTA, origemPadrao: "HubSpot" };

test("negócio: a máquina do tempo — criado e fechado nas datas de origem", () => {
  const r = normalizarNegocio({ negocio: "ACME - Renovação", empresa: "ACME", nome: "Ana", valor: "R$ 12.500,00", estagio: "Closed Won", criado_em: "2022-03-10", fechamento: "2023-01-20" }, ctxN);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.negocio.etapa?.listId, 4);
  assert.equal(r.negocio.criadoEm?.toISOString(), "2022-03-10T15:00:00.000Z");
  assert.equal(r.negocio.fechadoEm?.toISOString(), "2023-01-20T15:00:00.000Z");
  assert.equal(r.negocio.valor, 12500);
  assert.equal(r.negocio.obs, "Negócio: ACME - Renovação");
  assert.equal(r.negocio.origem, "HubSpot");
});

test("negócio: o vendedor não data venda; fechado antes de criado; perda com motivo", () => {
  const v = normalizarNegocio({ empresa: "ACME", estagio: "Closed Won", fechamento: "2023-01-20" }, { ...ctxN, gestao: false });
  assert.ok(v.ok && v.negocio.fechadoEm === null && v.avisos.some((a) => /quem data venda passada é a gestão/.test(a)));
  const t = normalizarNegocio({ empresa: "ACME", estagio: "Closed Won", criado_em: "2023-05-01", fechamento: "2023-01-20" }, ctxN);
  assert.ok(t.ok && t.negocio.criadoEm?.toISOString() === "2023-01-20T15:00:00.000Z" && t.avisos.some((a) => /anterior à de criação/.test(a)));
  const p = normalizarNegocio({ empresa: "ACME", estagio: "Closed Lost", motivo_perda: "Achou caro", fechamento: "2023-02-01" }, ctxN);
  assert.ok(p.ok && p.negocio.motivoPerda === "preco" && p.negocio.fechadoEm !== null);
  const sem = normalizarNegocio({ negocio: "Só o nome" }, ctxN);
  assert.ok(sem.ok && sem.negocio.empresa === "Só o nome" && sem.negocio.nome === "Só o nome" && sem.negocio.obs === null);
  const desconhecida = normalizarNegocio({ empresa: "X", estagio: "Etapa nova" }, ctxN);
  assert.ok(desconhecida.ok && desconhecida.negocio.etapa?.listId === 1 && desconhecida.avisos.some((a) => /não estava no mapeamento/.test(a)));
  assert.deepEqual(normalizarNegocio({ valor: 10 }, ctxN), { ok: false, erro: "Sem empresa, contato nem nome do negócio." });
});

test("chaves: id de origem > e-mail > CNPJ > telefone; empresa+nome só sem nenhum deles", () => {
  assert.deepEqual(chavesDoContato({ externoId: "901", externoOrigem: "hubspot", email: "A@B.com", documento: "12.345.678/0001-90", telefone: "(11) 98888-7777", empresa: "ACME" }),
    ["x:hubspot:901", "e:a@b.com", "d:12345678000190", "t:11988887777"]);
  assert.deepEqual(chavesDoContato({ empresa: "Açaí do Zé", nome: "Zé" }), ["n:acai do ze|ze"]);
  assert.deepEqual(chavesDoNegocio({ empresa: "ACME", nome: "Ana", valor: 10.5 }), ["c:acme|ana|||1050"]);
  assert.equal(chavesDoNegocio({ externoId: "77", externoOrigem: "hubspot", empresa: "ACME" })[0], "x:hubspot:77");
});

test("reimportar: atualizar, só completar ou pular — e nunca apagar", () => {
  const existente = { nome: "Ana", email: null as string | null, cargo: "Compras", valor: 100 };
  assert.deepEqual(mesclar(existente, { nome: "Ana Souza", email: "ana@x.com", cargo: "", valor: 100 }, "atualizar", ["nome", "email", "cargo", "valor"]), { nome: "Ana Souza", email: "ana@x.com" });
  assert.deepEqual(mesclar(existente, { nome: "Ana Souza", email: "ana@x.com" }, "completar", ["nome", "email"]), { email: "ana@x.com" });
  assert.deepEqual(mesclar(existente, { nome: "Outra" }, "pular", ["nome"]), {});
  assert.deepEqual(mesclar({ d: new Date("2022-01-01T00:00:00Z") }, { d: new Date("2022-01-01T00:00:00Z") }, "atualizar", ["d"]), {});
});

test("HubSpot: o registro da API vira a mesma linha de uma planilha", () => {
  const donos = new Map([["55", { id: "55", email: "carlos@acme.com", firstName: "Carlos", lastName: "A" }]]);
  const mapa = { dealname: "negocio", amount: "valor", dealstage: "estagio", createdate: "criado_em", closedate: "fechamento", hubspot_owner_id: "vendedor", "@empresa.name": "empresa", "@contato.nome": "nome", "@contato.email": "email" };
  const l = linhaDoHubspot(
    { id: "9001", properties: { dealname: "ACME - Anual", amount: "15000", dealstage: "closedwon", createdate: "2022-03-10T12:00:00Z", closedate: "2023-01-20T18:00:00Z", hubspot_owner_id: "55" } },
    mapa, { empresa: { name: "ACME Ltda" }, contato: { id: "301", firstname: "Ana", lastname: "Souza", email: "ana@acme.com" } }, donos,
  );
  assert.deepEqual(l, { externo_id: "9001", negocio: "ACME - Anual", valor: "15000", estagio: "closedwon", criado_em: "2022-03-10T12:00:00Z", fechamento: "2023-01-20T18:00:00Z", vendedor: "carlos@acme.com", empresa: "ACME Ltda", nome: "Ana Souza", email: "ana@acme.com", contato_externo_id: "301" });
  const c = linhaDoHubspot({ id: "1", properties: { firstname: "Rui", lastname: "Lima" } }, { firstname: "nome", lastname: "nome" }, {}, donos);
  assert.equal(c.nome, "Rui Lima", "duas propriedades no mesmo campo se juntam");
});

test("HubSpot: as etapas dos funis, em ordem, sem as arquivadas", () => {
  const e = etapasDosPipelines([
    { id: "p2", label: "Renovações", displayOrder: 1, stages: [{ id: "r1", label: "Renovar", displayOrder: 0, metadata: { probability: "0.5" } }] },
    { id: "default", label: "Vendas", displayOrder: 0, stages: [
      { id: "closedwon", label: "Closed won", displayOrder: 5, metadata: { probability: "1.0", isClosed: "true" } },
      { id: "appointmentscheduled", label: "Appointment scheduled", displayOrder: 0, metadata: { probability: "0.2" } },
      { id: "velha", label: "Velha", displayOrder: 1, archived: true },
      { id: "closedlost", label: "Closed lost", displayOrder: 6, metadata: { probability: "0.0", isClosed: "true" } },
    ] },
  ]);
  assert.deepEqual(e.map((x) => [x.id, x.tipo, x.funil]), [["appointmentscheduled", "aberta", "Vendas"], ["closedwon", "ganho", "Vendas"], ["closedlost", "perdido", "Vendas"], ["r1", "aberta", "Renovações"]]);
  assert.equal(tituloDeColuna("Appointment scheduled"), "APPOINTMENT SCHEDULED");
});

test("achar quem já existe: o e-mail é da pessoa, o CNPJ é da empresa", async () => {
  const { acharContato, acharNegocio } = await import("./migracao-regras.ts");
  const idx = new Map<string, number>([["e:ana@acme.com", 1], ["d:12345678000190", 1], ["t:11988887777", 1], ["x:hubspot:9", 7]]);
  // Outra pessoa da mesma empresa (mesmo CNPJ, outro e-mail): é outra pessoa.
  assert.equal(acharContato(idx, chavesDoContato({ email: "rui@acme.com", documento: "12.345.678/0001-90", telefone: "(11) 98888-7777" })), undefined);
  assert.equal(acharContato(idx, chavesDoContato({ email: "ANA@acme.com" })), 1);
  // Sem e-mail, o CNPJ (ou o telefone) reconhece.
  assert.equal(acharContato(idx, chavesDoContato({ documento: "12345678000190", empresa: "ACME" })), 1);
  assert.equal(acharContato(idx, chavesDoContato({ telefone: "11 98888-7777" })), 1);
  // O id de origem já visto decide; não visto, o e-mail segue valendo.
  assert.equal(acharContato(idx, chavesDoContato({ externoId: "9", externoOrigem: "hubspot", email: "outra@x.com" })), 7);
  assert.equal(acharContato(idx, chavesDoContato({ externoId: "10", externoOrigem: "hubspot", email: "ana@acme.com" })), 1);
  // Negócio com id de origem: só o id decide (a renovação do mês, mesmo valor, é outro negócio).
  const neg = new Map<string, number>([["x:hubspot:1", 50], [chavesDoNegocio({ empresa: "ACME", nome: "Ana", valor: 100 })[0]!, 51]]);
  assert.equal(acharNegocio(neg, chavesDoNegocio({ externoId: "2", externoOrigem: "hubspot", empresa: "ACME", nome: "Ana", valor: 100 })), undefined);
  assert.equal(acharNegocio(neg, chavesDoNegocio({ externoId: "1", externoOrigem: "hubspot" })), 50);
  assert.equal(acharNegocio(neg, chavesDoNegocio({ empresa: "ACME", nome: "Ana", valor: 100 })), 51);
});

test("negócio: a coluna \"Associated Contact\" da exportação do HubSpot vira nome + e-mail", () => {
  assert.deepEqual(contatoAssociado("Ana Souza (ana@acme.com.br)"), { nome: "Ana Souza", email: "ana@acme.com.br" });
  assert.deepEqual(contatoAssociado("Ana Souza (ANA@acme.com.br); Rui Lima (rui@beta.com)"), { nome: "Ana Souza", email: "ana@acme.com.br" });
  assert.deepEqual(contatoAssociado("(so@email.com)"), { nome: null, email: "so@email.com" });
  assert.equal(contatoAssociado("Ana Souza"), null);
  assert.equal(contatoAssociado("Ana (gerente)"), null);
  assert.equal(contatoAssociado(""), null);
  const r = normalizarNegocio({ negocio: "Renovação", empresa: "ACME", nome: "Ana Souza (ana@acme.com.br); Rui (rui@x.com)", estagio: "Qualified" }, ctxN);
  assert.ok(r.ok && r.negocio.nome === "Ana Souza" && r.negocio.email === "ana@acme.com.br");
  // O e-mail da própria linha vale mais que o do parêntese.
  const e = normalizarNegocio({ empresa: "ACME", nome: "Ana Souza (ana@acme.com.br)", email: "outra@acme.com.br" }, ctxN);
  assert.ok(e.ok && e.negocio.nome === "Ana Souza" && e.negocio.email === "outra@acme.com.br");
  // Só o parêntese, sem empresa: o nome do negócio ocupa o lugar do contato.
  const s = normalizarNegocio({ negocio: "Projeto X", nome: "(so@email.com)" }, ctxN);
  assert.ok(s.ok && s.negocio.empresa === "Projeto X" && s.negocio.nome === "Projeto X" && s.negocio.email === "so@email.com");
  // Um nome comum, com parêntese que não é e-mail, fica como veio.
  const c = normalizarNegocio({ empresa: "ACME", nome: "Ana (compras)" }, ctxN);
  assert.ok(c.ok && c.negocio.nome === "Ana (compras)" && c.negocio.email === null);
});
