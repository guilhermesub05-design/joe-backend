import { and, eq, inArray } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import {
  db, companiesTable, usersTable, sellersTable, leadsTable,
  boardListsTable, contactsTable, productsTable, userPermissionsTable, perfisDeAcessoTable,
  meetingsTable, leadHistoryTable,
} from "@workspace/db";
import { hashPassword } from "./password";
import { esquecerLicenca } from "./licenca";
import { esquecerPermissoes, esquecerPerfil } from "./modulos";
import { esquecerVinculo } from "./tenant";
import { logger } from "./logger";
import { emBR } from "./demonstracao-tempo";

// ─────────────────────────────────────────────────────────────────────────────
// O ambiente de demonstração
//
// Cria duas empresas fictícias completas, com gente, funil, contatos e
// produtos, para você ver funcionando em vez de acreditar na minha palavra.
//
// POR QUE DUAS EMPRESAS, E NÃO UMA
//
// Porque a coisa mais importante que construímos não aparece com uma só. Com a
// Acme e a Vertex lado a lado, você entra numa e vê que a outra não existe ali
// — e isso é o produto inteiro, não um detalhe. Com uma empresa só, o
// isolamento continua sendo uma afirmação minha.
//
// POR QUE ELE É SEGURO
//
// Tudo o que este arquivo escreve carrega o `owner_id` de uma das duas empresas
// fictícias. Ele nunca lê nem toca em linha de outra empresa — e isso não é
// disciplina minha: é a mesma parede que separa dois clientes de verdade. A
// remoção apaga exatamente o que foi criado, filtrando pelos mesmos ids.
//
// A REMOÇÃO É PARTE DA FUNCIONALIDADE, NÃO UM EXTRA
//
// Dado de demonstração que não sai vira lixo permanente numa base de produção,
// e daqui a três meses ninguém lembra o que era de verdade. Por isso a marca
// (DEMO) está no nome das empresas, o e-mail é @demo.joe, e existe um botão que
// tira tudo.
//
// UM DETALHE DELIBERADO: o vendedor "Júnior" nasce SEM cadastro na Equipe. Não
// é esquecimento — é o caso que produz a tela de "seu acesso não foi ligado à
// equipe". É o tipo de coisa que você precisa ver uma vez para reconhecer
// quando um cliente ligar descrevendo a tela vazia dele.
// ─────────────────────────────────────────────────────────────────────────────

export const MARCA_DEMO = "(DEMO)";
// Issue #11 (B9): nenhuma senha conhecida. Os logins de demonstração nascem com uma senha aleatória que
// ninguém vê, a entrada por senha de um e-mail @demo.joe é recusada, e o Master Admin entra em cada papel
// pelo "Entrar como" (POST /admin/demo/entrar), auditado.
export const DOMINIO_DEMO = "@demo.joe";
export const ehLoginDeDemo = (email: unknown): boolean => typeof email === "string" && email.trim().toLowerCase().endsWith(DOMINIO_DEMO);
const DOMINIO = "@demo.joe";

const HOJE = () => new Date();
const diasAtras = (d: number) => new Date(Date.now() - d * 86400_000);

type Resumo = {
  criado: boolean;
  empresas: { id: number; nome: string }[];
  logins: { email: string; papel: string; empresa: string; nota?: string }[];
  totais: Record<string, number>;
};

async function empresasDemo(): Promise<{ id: number; nome: string }[]> {
  const todas = await db.select({ id: companiesTable.id, nome: companiesTable.nome }).from(companiesTable);
  return todas.filter((c) => c.nome.includes(MARCA_DEMO));
}

/** Já existe ambiente de demonstração? */
export async function statusDemo(): Promise<{ existe: boolean; empresas: { id: number; nome: string }[] }> {
  const e = await empresasDemo();
  return { existe: e.length > 0, empresas: e };
}

// ── Os dados fictícios ──────────────────────────────────────────────
// Nomes e empresas inventados de propósito, e marcados com (DEMO): ninguém deve
// conseguir confundir isto com cliente de verdade, nem numa lista corrida.

const COLUNAS = [
  { title: "Entrou", color: "#22d3ee", isWon: false, isLost: false },
  { title: "Qualificado", color: "#60a5fa", isWon: false, isLost: false },
  { title: "Proposta", color: "#a78bfa", isWon: false, isLost: false },
  { title: "Negociação", color: "#fbbf24", isWon: false, isLost: false },
  { title: "Ganho", color: "#2fe08a", isWon: true, isLost: false },
  { title: "Perdido", color: "#ff5470", isWon: false, isLost: true },
];

// Espalhados por coluna, valor e data de propósito: é isso que faz o Kanban, o
// Analytics, o Ranking e o brief do JOE AI terem o que mostrar. Um funil onde
// tudo entrou hoje e vale mil reais não exercita tela nenhuma.
const NEGOCIOS = [
  { nome: "Marina Prado", empresa: "Tecelagem Aurora", valor: 48000, col: 3, vend: 0, dias: 22, origem: "Indicação", segmento: "Indústria", score: 82 },
  { nome: "Rogério Klein", empresa: "Klein Equipamentos", valor: 127500, col: 3, vend: 0, dias: 31, origem: "Site", segmento: "Indústria", score: 74 },
  { nome: "Patrícia Sousa", empresa: "Rede Bom Preço", valor: 22400, col: 2, vend: 1, dias: 9, origem: "WhatsApp", segmento: "Varejo", score: 66 },
  { nome: "Eduardo Lacerda", empresa: "Lacerda Log", valor: 61000, col: 2, vend: 0, dias: 14, origem: "Google Ads", segmento: "Logística", score: 71 },
  { nome: "Simone Vieira", empresa: "Clínica Vitalis", valor: 18900, col: 1, vend: 1, dias: 5, origem: "Instagram", segmento: "Saúde", score: 58 },
  { nome: "Alberto Nunes", empresa: "Nunes Contabilidade", valor: 9600, col: 1, vend: 1, dias: 3, origem: "Indicação", segmento: "Serviços", score: 44 },
  { nome: "Cristina Amaral", empresa: "Amaral Alimentos", valor: 73000, col: 0, vend: 0, dias: 1, origem: "Site", segmento: "Alimentício", score: 51 },
  { nome: "Fábio Toledo", empresa: "Toledo Transportes", valor: 15200, col: 0, vend: 1, dias: 2, origem: "WhatsApp", segmento: "Logística", score: 39 },
  { nome: "Helena Ribeiro", empresa: "Ribeiro & Filhos", valor: 96000, col: 4, vend: 0, dias: 40, origem: "Indicação", segmento: "Distribuição", score: 91 },
  { nome: "Marcos Dantas", empresa: "Dantas Materiais", valor: 34500, col: 4, vend: 1, dias: 55, origem: "Site", segmento: "Construção", score: 88 },
  { nome: "Luciana Bastos", empresa: "Bastos Móveis", valor: 27800, col: 5, vend: 1, dias: 48, origem: "Google Ads", segmento: "Varejo", score: 22 },
  { nome: "Otávio Meireles", empresa: "Meireles Seguros", valor: 41000, col: 5, vend: 0, dias: 62, origem: "Site", segmento: "Financeiro", score: 31 },
];

// A precificação de demonstração mostra os quatro estados na tela: na margem,
// abaixo da margem, no prejuízo (o treinamento: R$ 3.200 não pagam as horas
// mais impostos e estrutura) e um produto ainda sem custo para precificar.
const PRECO_DEMO = { dvImpostos: "6.00", impostos: { das: 600 }, dvTaxas: "2.00", dfPercentual: "25.00", margemAlvo: "20.00" };
const PRODUTOS = [
  { name: "Plano Essential — anual", category: "Assinatura", price: "9900.00", commissionRate: "8.00", custoAquisicao: "3200.00", ...PRECO_DEMO },
  { name: "Plano Performance — anual", category: "Assinatura", price: "24900.00", commissionRate: "8.00", custoAquisicao: "9800.00", ...PRECO_DEMO },
  { name: "Implantação assistida", category: "Serviço", price: "6500.00", commissionRate: "5.00", custoAquisicao: "3900.00", ...PRECO_DEMO, dvTaxas: "0.00" },
  { name: "Treinamento da equipe (8h)", category: "Serviço", price: "3200.00", commissionRate: "5.00", custoAquisicao: "2400.00", freteEntrada: "250.00", ...PRECO_DEMO, dvTaxas: "0.00" },
  { name: "Integração com ERP", category: "Serviço", price: "12800.00", commissionRate: "3.00" },
];

/**
 * Monta o ambiente. Idempotente: se já existir, devolve o que existe em vez de
 * duplicar — apertar o botão duas vezes é o que mais acontece quando a primeira
 * demora um pouco.
 */
export async function criarDemo(): Promise<Resumo> {
  const jaTem = await statusDemo();
  if (jaTem.existe) {
    return { criado: false, empresas: jaTem.empresas, logins: loginsConhecidos(), totais: {} };
  }

  const senha = await hashPassword(randomBytes(32).toString("hex"));
  const totais: Record<string, number> = { empresas: 0, pessoas: 0, vendedores: 0, negocios: 0, contatos: 0, produtos: 0 };

  // ── Empresa 1: a que você vai explorar ──
  const [acme] = await db.insert(companiesTable).values({ nome: `Acme Distribuidora ${MARCA_DEMO}` }).returning();
  totais.empresas++;

  const [roberto] = await db.insert(usersTable).values({
    name: "Roberto Nunes", email: `roberto${DOMINIO}`, password: senha,
    company: "Acme Distribuidora", role: "diretor", companyId: acme.id,
  }).returning();
  await db.update(companiesTable).set({ fundadorId: roberto.id }).where(eq(companiesTable.id, acme.id));

  // A gestora: conduz a operação da Acme, um degrau abaixo do Roberto. Existe
  // para você ver a diferença entre os dois papéis — ela não tem Plano nem
  // Configurações, e em Usuários & Acessos mexe só nos vendedores.
  await db.insert(usersTable).values({
    name: "Marina Duarte", email: `marina${DOMINIO}`, password: senha,
    company: "Acme Distribuidora", role: "gestor", companyId: acme.id,
  });

  const [carlos] = await db.insert(usersTable).values({
    name: "Carlos Silva", email: `carlos${DOMINIO}`, password: senha,
    company: "Acme Distribuidora", role: "vendedor", companyId: acme.id,
  }).returning();
  const [ana] = await db.insert(usersTable).values({
    name: "Ana Souza", email: `ana${DOMINIO}`, password: senha,
    company: "Acme Distribuidora", role: "vendedor", companyId: acme.id,
  }).returning();
  // O Júnior nasce SEM cadastro na Equipe, de propósito (ver cabeçalho).
  await db.insert(usersTable).values({
    name: "Júnior Pacheco", email: `junior${DOMINIO}`, password: senha,
    company: "Acme Distribuidora", role: "vendedor", companyId: acme.id,
  });
  totais.pessoas += 5;

  const vendedores = await db.insert(sellersTable).values([
    { ownerId: acme.id, name: "Carlos Silva", role: "Vendedor sênior", email: `carlos${DOMINIO}`, status: "online", revenue: "96000.00", target: "120000.00", commissionRate: "6.00" },
    { ownerId: acme.id, name: "Ana Souza", role: "Vendedora", email: `ana${DOMINIO}`, status: "busy", revenue: "34500.00", target: "80000.00", commissionRate: "5.00" },
  ]).returning();
  totais.vendedores = vendedores.length;

  const colunas = await db.insert(boardListsTable).values(
    COLUNAS.map((c, i) => ({ ownerId: acme.id, title: c.title, color: c.color, position: i, isWon: c.isWon, isLost: c.isLost })),
  ).returning();

  // Carlos vê só os negócios dele — e é por isso que os negócios estão
  // distribuídos entre os dois vendedores em vez de todos num só. Entrando
  // como ele, você vê o funil encolher; como Roberto, vê inteiro.
  await db.insert(leadsTable).values(NEGOCIOS.map((n, i) => ({
    ownerId: acme.id,
    nome: n.nome, empresa: n.empresa, email: `contato@${n.empresa.toLowerCase().replace(/[^a-z]/g, "")}.com.br`,
    telefone: `55319${String(80000000 + i * 137).slice(0, 8)}`,
    valor: `${n.valor}.00`, score: n.score,
    listId: colunas[n.col]?.id ?? colunas[0].id, position: i,
    segmento: n.segmento, origem: n.origem,
    sellerId: vendedores[n.vend]?.id ?? null,
    dataCriacao: diasAtras(n.dias),
    closedAt: n.col >= 4 ? diasAtras(Math.max(0, n.dias - 7)) : null,
    obs: n.col === 3 ? "Aguardando aprovação do financeiro do cliente." : null,
  })));
  totais.negocios = NEGOCIOS.length;

  await db.insert(contactsTable).values(NEGOCIOS.slice(0, 8).map((n, i) => ({
    ownerId: acme.id, empresa: n.empresa, nome: n.nome,
    email: `contato@${n.empresa.toLowerCase().replace(/[^a-z]/g, "")}.com.br`,
    telefone: `55319${String(80000000 + i * 137).slice(0, 8)}`,
    cargo: i % 3 === 0 ? "Diretor" : i % 3 === 1 ? "Gerente de Compras" : "Sócio",
    segmento: n.segmento, sellerId: vendedores[n.vend]?.id ?? null,
  })));
  totais.contatos = 8;

  await db.insert(productsTable).values(PRODUTOS.map((p) => ({ ...p, ownerId: acme.id })));
  totais.produtos = PRODUTOS.length;

  // Uma chave desligada de propósito: entrando como Carlos, o Analytics some do
  // menu E a rota responde 403. É a diferença entre esconder o botão e fechar a
  // porta, que dá para ver em dez segundos.
  await db.insert(userPermissionsTable).values([
    { userId: carlos.id, companyId: acme.id, modulo: "analytics", permitido: false, updatedBy: roberto.id },
    { userId: ana.id, companyId: acme.id, modulo: "analytics", permitido: true, updatedBy: roberto.id },
  ]);

  // ── Empresa 2: existe para provar que a primeira não a enxerga ──
  const [vertex] = await db.insert(companiesTable).values({ nome: `Vertex Consultoria ${MARCA_DEMO}` }).returning();
  totais.empresas++;
  const [bruna] = await db.insert(usersTable).values({
    name: "Bruna Lima", email: `bruna${DOMINIO}`, password: senha,
    company: "Vertex Consultoria", role: "diretor", companyId: vertex.id,
  }).returning();
  await db.update(companiesTable).set({ fundadorId: bruna.id }).where(eq(companiesTable.id, vertex.id));
  totais.pessoas++;

  const colsVertex = await db.insert(boardListsTable).values(
    COLUNAS.map((c, i) => ({ ownerId: vertex.id, title: c.title, color: c.color, position: i, isWon: c.isWon, isLost: c.isLost })),
  ).returning();
  await db.insert(leadsTable).values([
    { ownerId: vertex.id, nome: "Paulo Sérgio", empresa: "Horizonte Móveis", email: "paulo@horizonte.com.br", telefone: "5511988887777", valor: "58000.00", score: 77, listId: colsVertex[2].id, position: 0, segmento: "Indústria", origem: "Indicação", dataCriacao: diasAtras(11) },
    { ownerId: vertex.id, nome: "Renata Coelho", empresa: "Coelho Advogados", email: "renata@coelhoadv.com.br", telefone: "5511977776666", valor: "31000.00", score: 63, listId: colsVertex[1].id, position: 1, segmento: "Jurídico", origem: "Site", dataCriacao: diasAtras(4) },
  ]);
  totais.negocios += 2;

  // Caches limpos: sem isto, o primeiro login numa empresa recém-criada poderia
  // pegar meio minuto de resposta velha e parecer quebrado logo na estreia.
  esquecerLicenca(); esquecerPermissoes(); esquecerPerfil(); esquecerVinculo();

  logger.info({ acme: acme.id, vertex: vertex.id, totais }, "[demo] ambiente de demonstração criado");
  return {
    criado: true,
    empresas: [{ id: acme.id, nome: acme.nome }, { id: vertex.id, nome: vertex.nome }],
    logins: loginsConhecidos(),
    totais,
  };
}

function loginsConhecidos() {
  return [
    { email: `roberto${DOMINIO}`, papel: "Diretor", empresa: "Acme Distribuidora (DEMO)", nota: "O dono da conta: vê a operação inteira da Acme, administra a equipe, o plano e as configurações." },
    { email: `marina${DOMINIO}`, papel: "Gestora", empresa: "Acme Distribuidora (DEMO)", nota: "Um degrau abaixo do Roberto: conduz a operação e os vendedores, sem Plano nem Configurações." },
    { email: `carlos${DOMINIO}`, papel: "Vendedor", empresa: "Acme Distribuidora (DEMO)", nota: "Vê só os negócios dele. O Analytics está DESLIGADO para ele." },
    { email: `ana${DOMINIO}`, papel: "Vendedora", empresa: "Acme Distribuidora (DEMO)", nota: "Vê só os negócios dela, com o Analytics ligado." },
    { email: `junior${DOMINIO}`, papel: "Vendedor", empresa: "Acme Distribuidora (DEMO)", nota: "SEM cadastro na Equipe — é ele que mostra a tela de acesso não vinculado." },
    { email: `bruna${DOMINIO}`, papel: "Diretora", empresa: "Vertex Consultoria (DEMO)", nota: "Outra empresa. Não enxerga nada da Acme." },
  ];
}

/**
 * Apaga tudo o que a demonstração criou, e só isso.
 *
 * Filtra pelos ids das empresas fictícias em toda tabela. Nenhum DELETE aqui
 * roda sem esse filtro — é a diferença entre limpar a demonstração e limpar a
 * base de um cliente.
 */
export async function removerDemo(): Promise<{ removido: boolean; empresas: number }> {
  const alvo = await empresasDemo();
  if (alvo.length === 0) return { removido: false, empresas: 0 };
  const ids = alvo.map((c) => c.id);

  await db.delete(leadsTable).where(inArray(leadsTable.ownerId, ids));
  await db.delete(contactsTable).where(inArray(contactsTable.ownerId, ids));
  await db.delete(boardListsTable).where(inArray(boardListsTable.ownerId, ids));
  await db.delete(productsTable).where(inArray(productsTable.ownerId, ids));
  await db.delete(sellersTable).where(inArray(sellersTable.ownerId, ids));
  await db.delete(userPermissionsTable).where(inArray(userPermissionsTable.companyId, ids));
  await db.delete(perfisDeAcessoTable).where(inArray(perfisDeAcessoTable.companyId, ids));
  await db.delete(usersTable).where(inArray(usersTable.companyId, ids));
  await db.delete(companiesTable).where(inArray(companiesTable.id, ids));

  esquecerLicenca(); esquecerPermissoes(); esquecerPerfil(); esquecerVinculo();
  logger.info({ ids }, "[demo] ambiente de demonstração removido");
  return { removido: true, empresas: ids.length };
}

// ─────────────────────────────────────────────────────────────────────────────
// Os dados de demonstração DENTRO de uma empresa de verdade
//
// Para a reunião de venda: o Master Admin provisiona a empresa do cliente com o
// nome dele e liga "Popular com dados de demonstração" — o portal nasce com o
// funil cheio, o Dashboard e o Analytics com números, a Agenda com reuniões.
// Aqui não nasce nenhum login fictício: quem entra é o dono de verdade, pelo
// convite. Os ids de tudo o que foi criado ficam na empresa (companies.demo)
// para saírem inteiros depois, com um clique no Command Center — e só eles.
// ─────────────────────────────────────────────────────────────────────────────
type ExecutorDemo = Pick<typeof db, "select" | "insert" | "update" | "delete">;
export type DemoDaEmpresa = {
  criado_em: string;
  colunas: number[]; vendedores: number[]; negocios: number[]; contatos: number[]; produtos: number[]; reunioes: number[];
};
const MOTIVO_DA_PERDA: Record<string, "preco" | "concorrente" | "timing"> = { "Bastos Móveis": "preco", "Meireles Seguros": "concorrente" };

export async function semearDemonstracao(exec: ExecutorDemo, empresa: number, o: { nota?: string } = {}): Promise<{ demo: DemoDaEmpresa; totais: Record<string, number> }> {
  // As colunas de um funil de vendas (as da demonstração), só se a empresa ainda
  // não tiver nenhuma — e então o Kanban não cria as padrão por cima.
  const jaTem = await exec.select({ id: boardListsTable.id, isWon: boardListsTable.isWon, isLost: boardListsTable.isLost })
    .from(boardListsTable).where(eq(boardListsTable.ownerId, empresa)).orderBy(boardListsTable.position);
  const colunas = jaTem.length
    ? jaTem
    : await exec.insert(boardListsTable).values(COLUNAS.map((c, i) => ({ ownerId: empresa, title: c.title, color: c.color, position: i, isWon: c.isWon, isLost: c.isLost })))
      .returning({ id: boardListsTable.id, isWon: boardListsTable.isWon, isLost: boardListsTable.isLost });
  const ganho = colunas.find((c) => c.isWon)?.id ?? colunas[colunas.length - 1]!.id;
  const perdido = colunas.find((c) => c.isLost)?.id ?? null;
  const abertas = colunas.filter((c) => !c.isWon && !c.isLost).map((c) => c.id);
  const colunaDe = (col: number): number => col === 4 ? ganho : col === 5 ? (perdido ?? abertas[0]!) : abertas[Math.min(col, abertas.length - 1)]!;

  const vendedores = await exec.insert(sellersTable).values([
    { ownerId: empresa, name: "Carlos Silva (exemplo)", role: "Vendedor sênior", status: "online", revenue: "96000.00", target: "120000.00", commissionRate: "6.00" },
    { ownerId: empresa, name: "Ana Souza (exemplo)", role: "Vendedora", status: "busy", revenue: "34500.00", target: "80000.00", commissionRate: "5.00" },
  ]).returning({ id: sellersTable.id });

  const negocios = await exec.insert(leadsTable).values(NEGOCIOS.map((n, i) => ({
    ownerId: empresa,
    nome: n.nome, empresa: n.empresa, email: `contato@${n.empresa.toLowerCase().normalize("NFD").replace(/[^a-z]/g, "")}.exemplo.com.br`,
    telefone: null,
    valor: `${n.valor}.00`, score: n.score,
    listId: colunaDe(n.col), position: i,
    segmento: n.segmento, origem: n.origem,
    sellerId: vendedores[n.vend]?.id ?? null,
    dataCriacao: diasAtras(n.dias),
    closedAt: n.col === 4 ? diasAtras(Math.max(0, n.dias - 7)) : null,
    motivoPerda: n.col === 5 ? (MOTIVO_DA_PERDA[n.empresa] ?? "outro") : null,
    obs: n.col === 3 ? "Aguardando aprovação do financeiro do cliente. (dado de exemplo)" : (o.nota ?? "Dado de exemplo — sai com \"Apagar dados de demonstração\"."),
  }))).returning({ id: leadsTable.id });

  const contatos = await exec.insert(contactsTable).values(NEGOCIOS.slice(0, 8).map((n, i) => ({
    ownerId: empresa, empresa: n.empresa, nome: n.nome,
    email: `contato@${n.empresa.toLowerCase().normalize("NFD").replace(/[^a-z]/g, "")}.exemplo.com.br`,
    telefone: null,
    cargo: i % 3 === 0 ? "Diretor" : i % 3 === 1 ? "Gerente de Compras" : "Sócio",
    segmento: n.segmento, sellerId: vendedores[n.vend]?.id ?? null,
  }))).returning({ id: contactsTable.id });

  const produtos = await exec.insert(productsTable).values(PRODUTOS.map((p) => ({ ...p, ownerId: empresa }))).returning({ id: productsTable.id });

  // Três reuniões nos próximos dias: a Agenda abre com vida.
  // No horário de Brasília (o servidor roda em UTC: setHours dava 7h da manhã).
  const emDias = (d: number, h: number) => emBR(new Date(), d, h);
  const reunioes = await exec.insert(meetingsTable).values([
    { ownerId: empresa, leadId: negocios[1]?.id ?? null, sellerId: vendedores[0]?.id ?? null, titulo: "Apresentação da proposta — Klein Equipamentos (exemplo)", local: "Google Meet", scheduledAt: emDias(1, 10) },
    { ownerId: empresa, leadId: negocios[3]?.id ?? null, sellerId: vendedores[0]?.id ?? null, titulo: "Reunião de alinhamento — Lacerda Log (exemplo)", local: "Escritório do cliente", scheduledAt: emDias(2, 15) },
    { ownerId: empresa, leadId: negocios[4]?.id ?? null, sellerId: vendedores[1]?.id ?? null, titulo: "Primeira conversa — Clínica Vitalis (exemplo)", local: "Telefone", scheduledAt: emDias(3, 11) },
  ]).returning({ id: meetingsTable.id });

  const demo: DemoDaEmpresa = {
    criado_em: HOJE().toISOString(),
    colunas: jaTem.length ? [] : colunas.map((c) => c.id),
    vendedores: vendedores.map((v) => v.id), negocios: negocios.map((n) => n.id),
    contatos: contatos.map((c) => c.id), produtos: produtos.map((p) => p.id), reunioes: reunioes.map((r) => r.id),
  };
  return {
    demo,
    totais: { negocios: negocios.length, contatos: contatos.length, produtos: produtos.length, vendedores: vendedores.length, reunioes: reunioes.length },
  };
}

/** Lê o que companies.demo guardou, só com números de verdade (o resto é ignorado). */
export function lerDemoDaEmpresa(v: unknown): DemoDaEmpresa | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const ids = (k: string): number[] => Array.isArray(o[k]) ? (o[k] as unknown[]).filter((x): x is number => Number.isInteger(x) && (x as number) > 0) : [];
  return {
    criado_em: typeof o.criado_em === "string" ? o.criado_em : "",
    colunas: ids("colunas"), vendedores: ids("vendedores"), negocios: ids("negocios"),
    contatos: ids("contatos"), produtos: ids("produtos"), reunioes: ids("reunioes"),
  };
}

/**
 * Tira os dados de demonstração de UMA empresa: exatamente os ids guardados, e
 * sempre com o owner_id dela no filtro — nada de outra empresa, nem o que a
 * equipe criou de verdade nesse meio-tempo. As colunas ficam (os negócios de
 * verdade podem estar nelas).
 */
export async function apagarDemonstracao(empresa: number): Promise<{ removido: boolean; totais: Record<string, number> }> {
  const [e] = await db.select({ demo: companiesTable.demo }).from(companiesTable).where(eq(companiesTable.id, empresa)).limit(1);
  const d = lerDemoDaEmpresa(e?.demo);
  if (!d) return { removido: false, totais: {} };
  const totais: Record<string, number> = {};
  // Cada tabela com o MESMO par de filtros: o owner_id da empresa e os ids guardados.
  const nenhum = [0];
  const de = (ids: number[]) => (ids.length ? ids : nenhum);
  await db.transaction(async (tx) => {
    await tx.delete(leadHistoryTable).where(and(eq(leadHistoryTable.ownerId, empresa), inArray(leadHistoryTable.leadId, de(d.negocios))));
    totais.reunioes = (await tx.delete(meetingsTable).where(and(eq(meetingsTable.ownerId, empresa), inArray(meetingsTable.id, de(d.reunioes)))).returning({ id: meetingsTable.id })).length;
    totais.negocios = (await tx.delete(leadsTable).where(and(eq(leadsTable.ownerId, empresa), inArray(leadsTable.id, de(d.negocios)))).returning({ id: leadsTable.id })).length;
    totais.contatos = (await tx.delete(contactsTable).where(and(eq(contactsTable.ownerId, empresa), inArray(contactsTable.id, de(d.contatos)))).returning({ id: contactsTable.id })).length;
    totais.produtos = (await tx.delete(productsTable).where(and(eq(productsTable.ownerId, empresa), inArray(productsTable.id, de(d.produtos)))).returning({ id: productsTable.id })).length;
    totais.vendedores = (await tx.delete(sellersTable).where(and(eq(sellersTable.ownerId, empresa), inArray(sellersTable.id, de(d.vendedores)))).returning({ id: sellersTable.id })).length;
    await tx.update(companiesTable).set({ demo: null }).where(eq(companiesTable.id, empresa));
  });
  esquecerVinculo();
  logger.info({ empresa, totais }, "[demo] dados de demonstração removidos de uma empresa");
  return { removido: true, totais };
}
