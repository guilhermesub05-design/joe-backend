// Rodada 1 do Jarvis: lê do banco o contexto vivo de quem fala com o JOE AI, sempre escopado à empresa
// (owner_id) e ao alcance do papel: o vendedor só vê o recorte dele; a gestão, a empresa.
import { and, eq, gte, inArray, lt } from "drizzle-orm";
import { db, leadsTable, boardListsTable, leadHistoryTable, meetingsTable, propostaFollowupsTable } from "@workspace/db";
import { condDoAlcance, type Alcance } from "../alcance";
import { negocioOperacional } from "../operacional";
import { carregarMetricas } from "../metricas";
import { margemDaEmpresa } from "../margem-dashboard";
import { negociosParados } from "../negocios-parados-regras";
import { empresaTemRecurso } from "../plano";
import type { DadosDoContexto } from "./contexto-vivo-regras";

export async function carregarContextoVivo(oid: number, alc: Alcance, agora: Date = new Date()): Promise<DadosDoContexto> {
  if (alc.tipo === "nada") return { tipo: "sem_vinculo", motivo: alc.motivo };
  const gestao = alc.tipo === "todos";
  const sellerId = alc.tipo === "meus" ? alc.sellerId : null;
  const [metricas, leads, listas] = await Promise.all([
    carregarMetricas(oid, { sellerId, agora }),
    db.select({ id: leadsTable.id, nome: leadsTable.nome, empresa: leadsTable.empresa, valor: leadsTable.valor, listId: leadsTable.listId, sellerId: leadsTable.sellerId, dataCriacao: leadsTable.dataCriacao })
      .from(leadsTable).where(and(eq(leadsTable.ownerId, oid), negocioOperacional, condDoAlcance(alc, leadsTable.sellerId))),
    db.select({ id: boardListsTable.id, title: boardListsTable.title, isWon: boardListsTable.isWon, isLost: boardListsTable.isLost, position: boardListsTable.position })
      .from(boardListsTable).where(eq(boardListsTable.ownerId, oid)).orderBy(boardListsTable.position),
  ]);
  const ids = leads.map((l) => l.id);
  // O fim do dia de hoje no horário de Brasília (os follow-ups que vencem hoje).
  const fimDoDia = new Date(Date.UTC(agora.getUTCFullYear(), agora.getUTCMonth(), agora.getUTCDate(), 27, 0, 0) - (agora.getUTCHours() < 3 ? 86_400_000 : 0));
  const [historico, reunioes, propostas, margem, hoje] = await Promise.all([
    ids.length ? db.select({ leadId: leadHistoryTable.leadId, createdAt: leadHistoryTable.createdAt }).from(leadHistoryTable)
      .where(and(eq(leadHistoryTable.ownerId, oid), inArray(leadHistoryTable.leadId, ids))) : Promise.resolve([]),
    db.select({ id: meetingsTable.id, titulo: meetingsTable.titulo, quando: meetingsTable.scheduledAt }).from(meetingsTable)
      .where(and(eq(meetingsTable.ownerId, oid), eq(meetingsTable.status, "agendada"), lt(meetingsTable.scheduledAt, agora), condDoAlcance(alc, meetingsTable.sellerId))),
    gestao ? db.select({ id: propostaFollowupsTable.id }).from(propostaFollowupsTable)
      .where(and(eq(propostaFollowupsTable.ownerId, oid), eq(propostaFollowupsTable.status, "aguardando"))) : Promise.resolve(null),
    // A margem é do Hub Financeiro: só entra para a gestão de quem tem o módulo no plano.
    gestao ? empresaTemRecurso(oid, "financeiro").then((tem) => (tem ? margemDaEmpresa(oid, agora) : null)).catch(() => null) : Promise.resolve(null),
    db.select({ titulo: meetingsTable.titulo, quando: meetingsTable.scheduledAt }).from(meetingsTable)
      .where(and(eq(meetingsTable.ownerId, oid), eq(meetingsTable.status, "agendada"), gte(meetingsTable.scheduledAt, agora), lt(meetingsTable.scheduledAt, fimDoDia), condDoAlcance(alc, meetingsTable.sellerId))),
  ]);
  const abertas = listas.filter((l) => !l.isWon && !l.isLost);
  const funil = abertas.map((l) => {
    const ls = leads.filter((x) => x.listId === l.id);
    return { etapa: l.title, n: ls.length, valor: ls.reduce((s, x) => s + (parseFloat(String(x.valor)) || 0), 0) };
  }).filter((f) => f.n > 0);
  const daEquipe = new Set(metricas.por_vendedor.filter((v) => v.id != null).map((v) => v.id));
  const titulo = new Map(listas.map((l) => [l.id, l.title]));
  const aberta = new Set(abertas.map((l) => l.id));
  const semDono = gestao
    ? leads.filter((l) => l.listId != null && aberta.has(l.listId) && (l.sellerId == null || !daEquipe.has(l.sellerId)))
      .map((l) => ({ id: l.id, nome: l.empresa || l.nome || `Negócio #${l.id}`, valor: parseFloat(String(l.valor)) || 0, etapa: titulo.get(l.listId!) ?? "" }))
      .sort((a, b) => b.valor - a.valor)
    : null;
  const vencidos = reunioes.map((r) => ({ id: r.id, titulo: r.titulo, dias: Math.max(0, Math.floor((agora.getTime() - new Date(r.quando).getTime()) / 86_400_000)) }))
    .sort((a, b) => b.dias - a.dias);
  return {
    tipo: "ok", recorte: gestao ? "gestao" : "vendedor", metricas, funil,
    parados: negociosParados(leads, listas, historico, agora.getTime()),
    followups: { vencidos: vencidos.length, itens: vencidos,
      hoje: hoje.map((r) => ({ titulo: r.titulo, hora: new Date(r.quando).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" }) })) },
    propostasAguardando: propostas ? propostas.length : null,
    semDono, margem,
    baseVazia: funil.length === 0 && metricas.receita_mes === 0,
  };
}
