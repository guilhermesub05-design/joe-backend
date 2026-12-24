// E-mails no histórico (melhorias-59; aqui desde a 62, para o envio agendado usar também): o e-mail enviado vira um
// registro "email" no Histórico do negócio de quem recebeu. Um negócio por endereço (o aberto e mais recente; o do
// cliente vinculado também vale). O registro entra mesmo no negócio de outro vendedor (é a atividade daquele
// cliente); na volta, só o nome dos negócios que quem enviou enxerga no Kanban — dos outros, só a conta.
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db, leadsTable, contactsTable, leadHistoryTable } from "@workspace/db";
import type { Alcance } from "./alcance";
import type { EmailDaCaixa } from "./email";
import { enderecosDoEnvio, paresDoEnvio, registroDoEnvio } from "./email-historico-regras";

export type AnotadoNoHistorico = { negocios: { lead_id: number; nome: string; empresa: string }[]; outros: number; pares: { leadId: number; endereco: string }[] };

export async function anotarNoHistorico(oid: number, e: EmailDaCaixa, operador: string, a: Alcance): Promise<AnotadoNoHistorico> {
  const enderecos = enderecosDoEnvio([e.to, e.cc, e.bcc]);
  if (!enderecos.length) return { negocios: [], outros: 0, pares: [] };
  const lista = sql.join(enderecos.map((x) => sql`${x}`), sql`, `);
  const contatos = await db.select({ id: contactsTable.id, email: contactsTable.email }).from(contactsTable)
    .where(and(eq(contactsTable.ownerId, oid), sql`lower(trim(${contactsTable.email})) in (${lista})`)).limit(50);
  const doEndereco = sql`lower(trim(${leadsTable.email})) in (${lista})`;
  const negocios = await db.select({
    id: leadsTable.id, nome: leadsTable.nome, empresa: leadsTable.empresa, email: leadsTable.email, contactId: leadsTable.contactId,
    sellerId: leadsTable.sellerId, closedAt: leadsTable.closedAt, updatedAt: leadsTable.updatedAt,
  }).from(leadsTable)
    .where(and(eq(leadsTable.ownerId, oid), contatos.length ? or(doEndereco, inArray(leadsTable.contactId, contatos.map((c) => c.id))) : doEndereco))
    .limit(200);
  const pares = paresDoEnvio(enderecos, negocios.map((n) => ({ id: n.id, email: n.email, contactId: n.contactId, aberto: !n.closedAt, atualizado: n.updatedAt })), contatos);
  const ids = pares.map((p) => p.id);
  if (!ids.length) return { negocios: [], outros: 0, pares: [] };
  const { titulo, descricao } = registroDoEnvio({
    assunto: e.subject, para: enderecosDoEnvio([e.to], 100), cc: enderecosDoEnvio([e.cc], 100), cco: enderecosDoEnvio([e.bcc], 100), texto: e.text, anexos: e.attachments?.length ?? 0,
  });
  await db.insert(leadHistoryTable).values(ids.map((leadId) => ({ ownerId: oid, leadId, tipo: "email", titulo, descricao, operador: operador || "Sistema" })));
  const escolhidos = ids.map((id) => negocios.find((n) => n.id === id)!);
  const visiveis = escolhidos.filter((n) => a.tipo === "todos" || (a.tipo === "meus" && n.sellerId === a.sellerId));
  return { negocios: visiveis.map((n) => ({ lead_id: n.id, nome: n.nome, empresa: n.empresa })), outros: escolhidos.length - visiveis.length, pares: pares.map((p) => ({ leadId: p.id, endereco: p.endereco })) };
}
