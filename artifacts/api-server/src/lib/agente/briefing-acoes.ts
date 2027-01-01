// Rodada 3 do Jarvis: o JOE executa as ações do briefing, sempre com o ok de quem abriu (a tela mostra o cartão e
// só chama aqui depois do "Confirmar"). Tudo dentro do CRM e reversível: marcar o follow-up, mover a etapa, dar dono
// ao negócio sem dono, remarcar o follow-up vencido. O que sai para o cliente (WhatsApp, e-mail) continua pelo fluxo
// do agente, com o cartão "O cliente vai receber isto".
import { and, eq } from "drizzle-orm";
import { db, leadsTable, boardListsTable, meetingsTable, sellersTable, leadHistoryTable } from "@workspace/db";
import { condDoAlcance, type Alcance } from "../alcance";
import { moverLeadParaLista } from "../kanban";
import { notificar } from "../push";
import { proximoDiaUtilAs } from "./briefing-regras";

export type PedidoDeAcao = { tipo?: unknown; leadId?: unknown; meetingId?: unknown; sellerId?: unknown; listId?: unknown };
export type Resultado = { ok: true; texto: string } | { ok: false; status: number; erro: string };

const inteiro = (v: unknown) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };
const quando = (d: Date) => d.toLocaleString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });

async function negocio(oid: number, id: number | null, alc: Alcance) {
  if (!id) return null;
  const [l] = await db.select({ id: leadsTable.id, nome: leadsTable.nome, empresa: leadsTable.empresa, sellerId: leadsTable.sellerId })
    .from(leadsTable).where(and(eq(leadsTable.id, id), eq(leadsTable.ownerId, oid), condDoAlcance(alc, leadsTable.sellerId))).limit(1);
  return l ?? null;
}
async function anotar(oid: number, leadId: number, titulo: string, operador: string) {
  await db.insert(leadHistoryTable).values({ ownerId: oid, leadId, tipo: "nota", titulo: titulo.slice(0, 120), operador: `Agente JOE (${operador}, confirmado)` });
}

export async function executarAcaoDoBriefing(oid: number, alc: Alcance, operador: string, p: PedidoDeAcao, agora = new Date()): Promise<Resultado> {
  if (alc.tipo === "nada") return { ok: false, status: 403, erro: alc.motivo };
  const tipo = String(p.tipo ?? "");
  if (tipo === "retomar" || tipo === "mover") {
    const l = await negocio(oid, inteiro(p.leadId), alc);
    if (!l) return { ok: false, status: 404, erro: "Não achei esse negócio (ou ele é de outro vendedor)." };
    const nome = l.empresa || l.nome || `Negócio #${l.id}`;
    if (tipo === "retomar") {
      const em = proximoDiaUtilAs(agora, 10);
      const sellerId = l.sellerId ?? (alc.tipo === "meus" ? alc.sellerId : null);
      await db.insert(meetingsTable).values({ ownerId: oid, leadId: l.id, sellerId, titulo: `Retomar ${nome}`.slice(0, 200), descricao: "Follow-up marcado pelo JOE a partir do briefing do dia.", scheduledAt: em, status: "agendada" });
      await anotar(oid, l.id, `Follow-up marcado para ${quando(em)}`, operador);
      return { ok: true, texto: `Follow-up de ${nome} marcado na Agenda para ${quando(em)}.` };
    }
    const listId = inteiro(p.listId);
    const [lista] = listId ? await db.select({ id: boardListsTable.id, titulo: boardListsTable.title }).from(boardListsTable)
      .where(and(eq(boardListsTable.id, listId), eq(boardListsTable.ownerId, oid))).limit(1) : [];
    if (!lista) return { ok: false, status: 400, erro: "Escolha a etapa de destino." };
    if (!(await moverLeadParaLista(oid, l.id, lista.id))) return { ok: false, status: 409, erro: "Não consegui mover o negócio. Ele pode ter sido apagado." };
    await anotar(oid, l.id, `Movido para "${lista.titulo}"`, operador);
    return { ok: true, texto: `${nome} movido para "${lista.titulo}".` };
  }
  if (tipo === "dono") {
    if (alc.tipo !== "todos") return { ok: false, status: 403, erro: "Só a gestão passa um negócio para um vendedor." };
    const l = await negocio(oid, inteiro(p.leadId), alc);
    if (!l) return { ok: false, status: 404, erro: "Não achei esse negócio." };
    const sid = inteiro(p.sellerId);
    const [v] = sid ? await db.select({ id: sellersTable.id, nome: sellersTable.name }).from(sellersTable)
      .where(and(eq(sellersTable.id, sid), eq(sellersTable.ownerId, oid))).limit(1) : [];
    if (!v) return { ok: false, status: 400, erro: "Escolha o vendedor da equipe." };
    const nome = l.empresa || l.nome || `Negócio #${l.id}`;
    await db.update(leadsTable).set({ sellerId: v.id }).where(and(eq(leadsTable.id, l.id), eq(leadsTable.ownerId, oid)));
    await anotar(oid, l.id, `Dono: ${v.nome}`, operador);
    await notificar({ empresaId: oid, sellerId: v.id, tipo: "negocio_atribuido", titulo: `Novo negócio para você: ${nome}`, mensagem: `${operador} passou o negócio ${nome} para você.`, dados: { aba: "kanban", lead: l.id } }).catch(() => undefined);
    return { ok: true, texto: `${nome} agora é de ${v.nome} (o aviso já foi para o sino e o celular).` };
  }
  if (tipo === "remarcar") {
    const id = inteiro(p.meetingId);
    const [r] = id ? await db.select({ id: meetingsTable.id, titulo: meetingsTable.titulo, quando: meetingsTable.scheduledAt, leadId: meetingsTable.leadId })
      .from(meetingsTable).where(and(eq(meetingsTable.id, id), eq(meetingsTable.ownerId, oid), eq(meetingsTable.status, "agendada"), condDoAlcance(alc, meetingsTable.sellerId))).limit(1) : [];
    if (!r) return { ok: false, status: 404, erro: "Não achei esse follow-up (ou ele já foi feito)." };
    const hora = Number(new Date(r.quando).toLocaleString("en-US", { hour: "2-digit", hour12: false, timeZone: "America/Sao_Paulo" })) || 10;
    const em = proximoDiaUtilAs(agora, hora >= 8 && hora <= 18 ? hora : 10);
    await db.update(meetingsTable).set({ scheduledAt: em }).where(and(eq(meetingsTable.id, r.id), eq(meetingsTable.ownerId, oid)));
    if (r.leadId) await anotar(oid, r.leadId, `Follow-up "${r.titulo}" remarcado para ${quando(em)}`, operador);
    return { ok: true, texto: `"${r.titulo}" remarcado para ${quando(em)}.` };
  }
  return { ok: false, status: 400, erro: "Ação desconhecida." };
}
