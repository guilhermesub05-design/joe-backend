// O que o CRM sabe do cliente, para o "JOE responde" (o e-mail, melhorias-58, e o WhatsApp, melhorias-63): o negócio
// que quem pede enxerga no Kanban (o mesmo alcance), a coluna, as propostas e o histórico; ou o cliente de Contatos.
// Achado pelo e-mail ou pelo telefone (com ou sem o 55 e o nono dígito).
import { and, desc, eq, or, sql, type SQL } from "drizzle-orm";
import { db, leadsTable, contactsTable, proposalsTable, leadHistoryTable, boardListsTable } from "@workspace/db";
import type { Alcance } from "./alcance";
import { etapaLegivel, type FatosDaResposta, type NegocioParaIa } from "./email-ia-regras";
import { chaveDoTelefone } from "./whatsapp-ia-regras";

export type ContextoDoCrm = {
  negocio: (NegocioParaIa & { id: number; listId: number | null }) | null;
  outro: boolean;
  cliente: { id: number; nome: string | null; empresa: string | null } | null;
  propostas: FatosDaResposta["propostas"];
  historico: FatosDaResposta["historico"];
};
const COLUNAS = {
  id: leadsTable.id, nome: leadsTable.nome, empresa: leadsTable.empresa, estagio: leadsTable.estagio, listId: leadsTable.listId, valor: leadsTable.valor,
  score: leadsTable.score, origem: leadsTable.origem, obs: leadsTable.obs, sellerId: leadsTable.sellerId, dataCriacao: leadsTable.dataCriacao,
  closedAt: leadsTable.closedAt, telefone: leadsTable.telefone, contactId: leadsTable.contactId,
};
type Candidato = { id: number; nome: string; empresa: string; estagio: string | null; listId: number | null; valor: string; score: number | null;
  origem: string | null; obs: string | null; sellerId: number | null; dataCriacao: Date; closedAt: Date | null; telefone: string | null; contactId: number | null };

async function candidatos(oid: number, onde: SQL): Promise<Candidato[]> {
  return db.select(COLUNAS).from(leadsTable).where(and(eq(leadsTable.ownerId, oid), onde))
    .orderBy(sql`(${leadsTable.closedAt} is null) desc`, desc(leadsTable.updatedAt)).limit(20) as Promise<Candidato[]>;
}

/** Depois de achar os negócios do contato: o primeiro que quem pede enxerga, com a coluna, as propostas e o histórico. */
async function montar(oid: number, a: Alcance, negocios: Candidato[], cliente: ContextoDoCrm["cliente"]): Promise<ContextoDoCrm> {
  const l = negocios.find((x) => a.tipo === "todos" || (a.tipo === "meus" && x.sellerId === a.sellerId));
  if (!l) return { negocio: null, outro: negocios.length > 0, cliente, propostas: [], historico: [] };
  const [coluna] = l.listId
    ? await db.select({ titulo: boardListsTable.title, ganho: boardListsTable.isWon, perdido: boardListsTable.isLost })
      .from(boardListsTable).where(and(eq(boardListsTable.id, l.listId), eq(boardListsTable.ownerId, oid))).limit(1)
    : [];
  const [propostas, historico] = await Promise.all([
    db.select({ tipo: proposalsTable.tipo, titulo: proposalsTable.titulo, status: proposalsTable.status, valor: proposalsTable.valor, validade: proposalsTable.validade,
      aberturas: proposalsTable.aberturas, ultimaAbertura: proposalsTable.ultimaAberturaEm })
      .from(proposalsTable).where(and(eq(proposalsTable.ownerId, oid), eq(proposalsTable.leadId, l.id))).orderBy(desc(proposalsTable.createdAt)).limit(5),
    db.select({ tipo: leadHistoryTable.tipo, titulo: leadHistoryTable.titulo, descricao: leadHistoryTable.descricao, quando: leadHistoryTable.createdAt })
      .from(leadHistoryTable).where(eq(leadHistoryTable.leadId, l.id)).orderBy(desc(leadHistoryTable.createdAt)).limit(8),
  ]);
  return {
    negocio: {
      id: l.id, listId: l.listId, nome: l.nome, empresa: l.empresa, etapa: coluna?.titulo ?? etapaLegivel(l.estagio),
      situacao: coluna?.ganho ? "ganho" : coluna?.perdido ? "perdido" : "aberto",
      valor: Number(l.valor) || 0, score: l.score ?? null, origem: l.origem, obs: l.obs, criadoEm: l.dataCriacao,
    },
    outro: false, cliente, propostas, historico,
  };
}

/** Pelos e-mails (o de quem escreveu e o Responder-para; no enviado, quem recebeu). */
export async function crmPorEmail(oid: number, a: Alcance, enderecos: string[]): Promise<ContextoDoCrm> {
  if (!enderecos.length) return { negocio: null, outro: false, cliente: null, propostas: [], historico: [] };
  const lista = sql.join(enderecos.map((e) => sql`${e}`), sql`, `);
  const [cliente] = await db.select({ id: contactsTable.id, nome: contactsTable.nome, empresa: contactsTable.empresa })
    .from(contactsTable).where(and(eq(contactsTable.ownerId, oid), sql`lower(trim(${contactsTable.email})) in (${lista})`)).limit(1);
  const doEndereco = sql`lower(trim(${leadsTable.email})) in (${lista})`;
  return montar(oid, a, await candidatos(oid, cliente ? or(doEndereco, eq(leadsTable.contactId, cliente.id))! : doEndereco), cliente ?? null);
}

/** Pelo telefone do WhatsApp: o mesmo número com ou sem 55, nono dígito e máscara. */
export async function crmPorTelefone(oid: number, a: Alcance, telefone: string): Promise<ContextoDoCrm> {
  const chave = chaveDoTelefone(telefone);
  if (!chave) return { negocio: null, outro: false, cliente: null, propostas: [], historico: [] };
  const ult8 = chave.slice(-8);
  const fim8 = (c: unknown) => sql`right(regexp_replace(coalesce(${c}, ''), '\\D', '', 'g'), 8)`;
  const clientes = await db.select({ id: contactsTable.id, nome: contactsTable.nome, empresa: contactsTable.empresa, telefone: contactsTable.telefone })
    .from(contactsTable).where(and(eq(contactsTable.ownerId, oid), sql`${fim8(contactsTable.telefone)} = ${ult8}`)).limit(20);
  const c = clientes.find((x) => chaveDoTelefone(x.telefone) === chave);
  const cliente = c ? { id: c.id, nome: c.nome, empresa: c.empresa } : null;
  const doTelefone = sql`${fim8(leadsTable.telefone)} = ${ult8}`;
  const todos = await candidatos(oid, cliente ? or(doTelefone, eq(leadsTable.contactId, cliente.id))! : doTelefone);
  return montar(oid, a, todos.filter((n) => chaveDoTelefone(n.telefone) === chave || (cliente && n.contactId === cliente.id)), cliente);
}
