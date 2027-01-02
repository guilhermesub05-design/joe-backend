// Rodada 3 do Jarvis: o JOE executa as ações do briefing, sempre com o ok de quem abriu (a tela mostra o cartão e
// só chama aqui depois do "Confirmar"). Tudo dentro do CRM e reversível: marcar o follow-up, mover a etapa, dar dono
// ao negócio sem dono, remarcar o follow-up vencido. O que sai para o cliente (WhatsApp, e-mail) continua pelo fluxo
// do agente, com o cartão "O cliente vai receber isto".
import { and, eq } from "drizzle-orm";
import { db, pool, leadsTable, boardListsTable, meetingsTable, sellersTable, leadHistoryTable } from "@workspace/db";
import { condDoAlcance, type Alcance } from "../alcance";
import { moverLeadParaLista } from "../kanban";
import { notificar } from "../push";
import { proximoDiaUtilAs, diaBr, chaveDaAcao } from "./briefing-regras";

export type PedidoDeAcao = { tipo?: unknown; leadId?: unknown; meetingId?: unknown; sellerId?: unknown; listId?: unknown; trocarDono?: unknown };
export type Resultado = { ok: true; texto: string; jaFeito?: boolean } | { ok: false; status: number; erro: string; trocarDono?: { de: string; para: string } };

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

/** Idempotência: cada ação (tipo + alvo) só roda uma vez por dia; o segundo clique devolve o que já foi feito. */
async function reivindicar(oid: number, chave: string, dia: string): Promise<string | null | true> {
  const r = await pool.query(`INSERT INTO ia_acoes_executadas (owner_id, chave, dia) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING chave`, [oid, chave, dia]);
  if (r.rowCount) return true;
  const x = await pool.query(`SELECT resultado FROM ia_acoes_executadas WHERE owner_id = $1 AND chave = $2 AND dia = $3`, [oid, chave, dia]);
  return x.rows[0]?.resultado ?? null;
}
const concluir = (oid: number, chave: string, dia: string, texto: string) => pool.query(`UPDATE ia_acoes_executadas SET resultado = $4 WHERE owner_id = $1 AND chave = $2 AND dia = $3`, [oid, chave, dia, texto]);
const soltar = (oid: number, chave: string, dia: string) => pool.query(`DELETE FROM ia_acoes_executadas WHERE owner_id = $1 AND chave = $2 AND dia = $3 AND resultado IS NULL`, [oid, chave, dia]);

/** As chaves das ações já feitas hoje (o briefing não reoferece). */
export async function acoesFeitasHoje(oid: number, agora = new Date()): Promise<Set<string>> {
  const r = await pool.query(`SELECT chave FROM ia_acoes_executadas WHERE owner_id = $1 AND dia = $2`, [oid, diaBr(agora)]);
  return new Set(r.rows.map((x) => String(x.chave)));
}

export async function executarAcaoDoBriefing(oid: number, alc: Alcance, operador: string, p: PedidoDeAcao, agora = new Date()): Promise<Resultado> {
  if (alc.tipo === "nada") return { ok: false, status: 403, erro: alc.motivo };
  const chave = chaveDaAcao(String(p.tipo ?? ""), inteiro(p.leadId) ?? inteiro(p.meetingId) ?? 0, inteiro(p.listId) ?? 0);
  if (!chave) return { ok: false, status: 400, erro: "Ação desconhecida." };
  const dia = diaBr(agora);
  // A reivindicação vem DEPOIS das checagens de escopo e permissão (dentro de executar, logo antes de gravar):
  // quem não pode fazer a ação nunca fica sabendo se outra pessoa já fez.
  let reivindicou = false;
  const antesDeGravar = async (): Promise<Resultado | null> => {
    const claim = await reivindicar(oid, chave, dia);
    if (claim === true) { reivindicou = true; return null; }
    return claim ? { ok: true, texto: `Já feito hoje: ${claim}`, jaFeito: true } : { ok: false, status: 409, erro: "Essa ação já está sendo feita. Espere um instante." };
  };
  try {
    const r = await executar(oid, alc, operador, p, agora, antesDeGravar);
    if (reivindicou) { if (r.ok) await concluir(oid, chave, dia, r.texto); else await soltar(oid, chave, dia); }
    return r;
  } catch (err) { if (reivindicou) await soltar(oid, chave, dia); throw err; }
}

async function executar(oid: number, alc: Alcance, operador: string, p: PedidoDeAcao, agora: Date, antesDeGravar: () => Promise<Resultado | null>): Promise<Resultado> {
  const tipo = String(p.tipo ?? "");
  if (tipo === "retomar" || tipo === "mover") {
    const l = await negocio(oid, inteiro(p.leadId), alc);
    if (!l) return { ok: false, status: 404, erro: "Não achei esse negócio (ou ele é de outro vendedor)." };
    const nome = l.empresa || l.nome || `Negócio #${l.id}`;
    if (tipo === "retomar") {
      const em = proximoDiaUtilAs(agora, 10);
      const sellerId = l.sellerId ?? (alc.tipo === "meus" ? alc.sellerId : null);
      { const j = await antesDeGravar(); if (j) return j; }
      await db.insert(meetingsTable).values({ ownerId: oid, leadId: l.id, sellerId, titulo: `Retomar ${nome}`.slice(0, 200), descricao: "Follow-up marcado pelo JOE a partir do briefing do dia.", scheduledAt: em, status: "agendada" });
      await anotar(oid, l.id, `Follow-up marcado para ${quando(em)}`, operador);
      return { ok: true, texto: `Follow-up de ${nome} marcado na Agenda para ${quando(em)}.` };
    }
    const listId = inteiro(p.listId);
    const [lista] = listId ? await db.select({ id: boardListsTable.id, titulo: boardListsTable.title, ganho: boardListsTable.isWon, perdido: boardListsTable.isLost }).from(boardListsTable)
      .where(and(eq(boardListsTable.id, listId), eq(boardListsTable.ownerId, oid))).limit(1) : [];
    if (!lista) return { ok: false, status: 400, erro: "Escolha a etapa de destino." };
    // Fechar (ganho ou perdido) é na tela do Kanban, com a confirmação do valor: o JOE não fecha negócio nem lança receita.
    if (lista.ganho || lista.perdido) return { ok: false, status: 400, erro: "Fechar como ganho ou perdido é pela tela do Kanban. O JOE só move entre as etapas abertas." };
    { const j = await antesDeGravar(); if (j) return j; }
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
    if (l.sellerId === v.id) return { ok: false, status: 400, erro: `${nome} já é de ${v.nome}.` };
    if (l.sellerId != null && p.trocarDono !== true) {
      const [atual] = await db.select({ nome: sellersTable.name }).from(sellersTable).where(and(eq(sellersTable.id, l.sellerId), eq(sellersTable.ownerId, oid))).limit(1);
      if (atual) return { ok: false, status: 409, erro: `${nome} já é de ${atual.nome}. Confirme a troca para passar para ${v.nome}.`, trocarDono: { de: atual.nome, para: v.nome } };
    }
    { const j = await antesDeGravar(); if (j) return j; }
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
    if (new Date(r.quando).getTime() >= agora.getTime()) return { ok: false, status: 400, erro: `"${r.titulo}" ainda não venceu: só remarco follow-up vencido.` };
    const hora = Number(new Date(r.quando).toLocaleString("en-US", { hour: "2-digit", hour12: false, timeZone: "America/Sao_Paulo" })) || 10;
    const em = proximoDiaUtilAs(agora, hora >= 8 && hora <= 18 ? hora : 10);
    { const j = await antesDeGravar(); if (j) return j; }
    await db.update(meetingsTable).set({ scheduledAt: em }).where(and(eq(meetingsTable.id, r.id), eq(meetingsTable.ownerId, oid)));
    if (r.leadId) await anotar(oid, r.leadId, `Follow-up "${r.titulo}" remarcado para ${quando(em)}`, operador);
    return { ok: true, texto: `"${r.titulo}" remarcado para ${quando(em)}.` };
  }
  return { ok: false, status: 400, erro: "Ação desconhecida." };
}
