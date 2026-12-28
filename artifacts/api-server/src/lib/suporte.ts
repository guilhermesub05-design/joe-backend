// Issue #12 (B10): o suporte com SLA — abrir chamado (app ou site), a conversa,
// a pausa enquanto espera o cliente, o relógio dos dois lados e o checador que
// avisa a plataforma aos 80% e no estouro. As regras puras estão em
// suporte-sla-regras.ts.

import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { db, pool, supportTicketsTable, supportMensagensTable, auditLogsTable, type SupportTicket } from "@workspace/db";
import { planoEfetivo } from "./plano-banco";
import { sobMedidaDaEmpresa } from "./licenca-sob-medida";
import { avisarMasterAdmin } from "./alerta";
import { enviarPelaPlataforma } from "./email-plataforma";
import { logger } from "./logger";
import {
  chaveSla, regraSla, prazos, somar, horasEntre, estadoDoRelogio, avisosDevidos, textoDeHoras, statusNovo, registrarEnvio,
  prioridadeValida, NOME_SLA, type ChaveSla, type EstadoSla,
} from "./suporte-sla-regras";

/** A régua do SLA da empresa agora (o plano em vigor; o Custom tem a dele). */
export async function chaveDaEmpresa(ownerId: number | null): Promise<ChaveSla> {
  if (!ownerId) return "starter";
  const [vigor, sob] = await Promise.all([planoEfetivo(ownerId).catch(() => null), sobMedidaDaEmpresa(ownerId).catch(() => null)]);
  return chaveSla(vigor?.plano ?? "free", !!sob?.personalizado);
}

const chaveDe = (t: Pick<SupportTicket, "planoSla">): ChaveSla => (t.planoSla as ChaveSla) || "starter";

export type Relogio = { prazo: string | null; estado: EstadoSla; restanteH: number; texto: string };
export type VistaSla = { plano: string; critico: boolean; corrida: boolean; resposta: Relogio; resolucao: Relogio };

/** O relógio dos dois prazos, para o cliente e para a fila. */
export function slaDoChamado(t: SupportTicket, agora = new Date()): VistaSla {
  const chave = chaveDe(t), regra = regraSla(chave, t.prioridade);
  const status = statusNovo(t.status);
  const r = estadoDoRelogio({ prazo: t.responderAte, total: regra.respostaH, corrida: regra.corrida, agora, feitoEm: t.respondidoEm });
  const pausado = status === "aguardando_cliente";
  // Pausado: o prazo da solução anda junto com o tempo, então mostramos o que faltava.
  const restPausa = pausado && t.restanteH !== null ? Number(t.restanteH) : null;
  const s = restPausa !== null
    ? { estado: "pausado" as EstadoSla, restanteH: restPausa }
    : estadoDoRelogio({ prazo: t.resolverAte, total: regra.resolucaoH, corrida: regra.corrida, agora, feitoEm: status === "resolvido" ? (t.resolvidoEm ?? t.updatedAt) : null });
  const txt = (e: { estado: EstadoSla; restanteH: number }) =>
    e.estado === "cumprido" ? "no prazo" : e.estado === "cumprido_atrasado" ? "fora do prazo"
      : e.estado === "estourado" ? `estourado há ${textoDeHoras(-e.restanteH, regra.corrida)}`
        : e.estado === "pausado" ? `pausado (faltam ${textoDeHoras(e.restanteH, regra.corrida)})`
          : `faltam ${textoDeHoras(e.restanteH, regra.corrida)}`;
  return {
    plano: NOME_SLA[chave], critico: t.prioridade === "critica", corrida: regra.corrida,
    resposta: { prazo: t.responderAte?.toISOString() ?? null, ...r, texto: txt(r) },
    resolucao: { prazo: pausado ? null : t.resolverAte?.toISOString() ?? null, ...s, texto: txt(s) },
  };
}

export async function abrirChamado(o: {
  ownerId: number | null; assunto: string; mensagem: string; categoria?: string; prioridade?: string;
  autor: string; autorEmail: string | null; canal: "app" | "site"; agora?: Date;
}): Promise<SupportTicket> {
  const agora = o.agora ?? new Date();
  const chave = await chaveDaEmpresa(o.ownerId);
  const prioridade = prioridadeValida(o.prioridade);
  const p = prazos(agora, regraSla(chave, prioridade));
  const [t] = await db.insert(supportTicketsTable).values({
    ownerId: o.ownerId, assunto: o.assunto.slice(0, 200), mensagem: o.mensagem.slice(0, 8000),
    categoria: o.categoria || "geral", prioridade, autor: o.autor.slice(0, 120), autorEmail: o.autorEmail,
    canal: o.canal, planoSla: chave, responderAte: p.responderAte, resolverAte: p.resolverAte, createdAt: agora,
  }).returning();
  await db.insert(supportMensagensTable).values({ ticketId: t.id, autor: t.autor, autorEmail: t.autorEmail, doSuporte: false, texto: t.mensagem, createdAt: agora });
  if (o.ownerId) {
    await db.insert(auditLogsTable).values({ ownerId: o.ownerId, operador: t.autor, evento: "SUPORTE_CHAMADO_ABERTO", detalhes: `Chamado #${t.id} (${o.canal}): ${t.assunto}` }).catch(() => undefined);
  }
  if (prioridade === "critica") {
    void avisarMasterAdmin({ titulo: `Chamado URGENTE #${t.id}`, linhas: [t.assunto, `Plano: ${NOME_SLA[chave]} · canal: ${o.canal}`, `Responder até ${p.responderAte.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}`] })
      .then((r) => gravarEnvio(t.id, ["abertura"], r.detalhe))
      .catch((err) => logger.warn({ msg: err instanceof Error ? err.message : String(err), chamado: t.id }, "[suporte] não gravei o aviso do urgente"));
  }
  return t;
}

export async function mensagensDoChamado(id: number) {
  return db.select().from(supportMensagensTable).where(eq(supportMensagensTable.ticketId, id)).orderBy(asc(supportMensagensTable.createdAt), asc(supportMensagensTable.id));
}

/** Pausa o relógio da solução (espera o cliente) guardando o que faltava. */
function pausa(t: SupportTicket, agora: Date): Partial<SupportTicket> {
  if (statusNovo(t.status) === "aguardando_cliente" || !t.resolverAte) return { status: "aguardando_cliente" };
  const regra = regraSla(chaveDe(t), t.prioridade);
  const resta = agora < t.resolverAte ? horasEntre(agora, t.resolverAte, regra.corrida) : 0;
  return { status: "aguardando_cliente", pausadoEm: agora, restanteH: String(resta) };
}
/** Volta o relógio: o novo prazo é agora mais o que faltava quando pausou. */
function retoma(t: SupportTicket, agora: Date, status: "em_andamento" | "aberto" = "em_andamento"): Partial<SupportTicket> {
  if (statusNovo(t.status) !== "aguardando_cliente") return { status };
  const regra = regraSla(chaveDe(t), t.prioridade);
  const resta = t.restanteH !== null ? Number(t.restanteH) : 0;
  return { status, resolverAte: somar(agora, resta, regra.corrida), pausadoEm: null, restanteH: null };
}

/**
 * Uma mensagem no chamado. Do suporte: a primeira marca a resposta; com
 * `aguardar`, o chamado passa a esperar o cliente (relógio da solução pausado).
 * Do cliente: se o chamado esperava por ele, o relógio volta.
 */
export async function novaMensagem(t: SupportTicket, o: { autor: string; autorEmail: string | null; doSuporte: boolean; texto: string; aguardar?: boolean; resolver?: boolean; agora?: Date }) {
  const agora = o.agora ?? new Date();
  const [m] = await db.insert(supportMensagensTable).values({ ticketId: t.id, autor: o.autor, autorEmail: o.autorEmail, doSuporte: o.doSuporte, texto: o.texto.slice(0, 8000), createdAt: agora }).returning();
  let upd: Partial<SupportTicket> = {};
  if (o.doSuporte) {
    if (!t.respondidoEm) upd.respondidoEm = agora;
    if (o.resolver) upd = { ...upd, ...(statusNovo(t.status) === "aguardando_cliente" ? retoma(t, agora) : {}), status: "resolvido", resolvidoEm: agora };
    else if (o.aguardar) upd = { ...upd, ...pausa(t, agora) };
    else if (statusNovo(t.status) === "aberto") upd.status = "em_andamento";
    upd.resposta = o.texto.slice(0, 8000); // a última resposta, para quem ainda lê o campo antigo
  } else if (statusNovo(t.status) === "aguardando_cliente") {
    upd = retoma(t, agora);
  } else if (statusNovo(t.status) === "resolvido") {
    // O cliente respondeu depois de resolvido: reabre com o prazo de solução da régua.
    const regra = regraSla(chaveDe(t), t.prioridade);
    upd = { status: "em_andamento", resolvidoEm: null, resolverAte: somar(agora, regra.resolucaoH, regra.corrida), alertas: { ...(t.alertas as object), resol80: null, resol100: null } };
  }
  const [novo] = Object.keys(upd).length
    ? await db.update(supportTicketsTable).set(upd).where(eq(supportTicketsTable.id, t.id)).returning()
    : [t];
  // A resposta do suporte também vai por e-mail para quem abriu (o chamado do site, principalmente).
  if (o.doSuporte && t.autorEmail) void avisarPorEmail(novo, o.texto);
  return { mensagem: m, chamado: novo };
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
async function avisarPorEmail(t: SupportTicket, texto: string): Promise<void> {
  const status = statusNovo(t.status);
  const fim = status === "resolvido" ? "Demos o chamado por resolvido. Se ainda precisar, responda pelo app (Suporte) que ele reabre."
    : status === "aguardando_cliente" ? "Estamos aguardando a sua resposta: responda pelo app, em Suporte."
      : "Seguimos acompanhando e avisamos por aqui.";
  try {
    await enviarPelaPlataforma({
      to: [t.autorEmail as string], subject: `JOE — resposta ao chamado #${t.id}: ${t.assunto}`,
      text: `${texto}\n\n${fim}\n\nChamado #${t.id} · Suporte JOE`,
      html: `<p style="font:14px sans-serif;white-space:pre-line">${esc(texto)}</p><p style="font:13px sans-serif;color:#555">${esc(fim)}</p><p style="font:12px sans-serif;color:#888">Chamado #${t.id} · Suporte JOE</p>`,
    });
  } catch (e) {
    logger.warn({ msg: e instanceof Error ? e.message.slice(0, 120) : String(e).slice(0, 120), chamado: t.id }, "[suporte] o e-mail da resposta não saiu");
  }
}

/** Troca de estado pela fila ou pelo cliente (resolver, reabrir, esperar o cliente). */
export async function mudarStatus(t: SupportTicket, status: string, agora = new Date()) {
  const alvo = statusNovo(status);
  let upd: Partial<SupportTicket>;
  if (alvo === "aguardando_cliente") upd = pausa(t, agora);
  else if (alvo === "resolvido") upd = { ...(statusNovo(t.status) === "aguardando_cliente" ? retoma(t, agora) : {}), status: "resolvido", resolvidoEm: agora };
  else upd = statusNovo(t.status) === "aguardando_cliente" ? retoma(t, agora, alvo === "aberto" ? "aberto" : "em_andamento") : { status: alvo, resolvidoEm: null };
  const [novo] = await db.update(supportTicketsTable).set(upd).where(eq(supportTicketsTable.id, t.id)).returning();
  return novo;
}

/** A fila mudou a prioridade: os prazos que ainda correm são refeitos pela régua nova, a partir da abertura. */
export async function mudarPrioridade(t: SupportTicket, prioridade: string) {
  const p = prioridadeValida(prioridade);
  const regra = regraSla(chaveDe(t), p);
  const novos = prazos(t.createdAt, regra);
  const upd: Partial<SupportTicket> = { prioridade: p };
  if (!t.respondidoEm) upd.responderAte = novos.responderAte;
  if (statusNovo(t.status) !== "resolvido" && statusNovo(t.status) !== "aguardando_cliente") upd.resolverAte = novos.resolverAte;
  const [novo] = await db.update(supportTicketsTable).set(upd).where(eq(supportTicketsTable.id, t.id)).returning();
  return novo;
}

// ── A fila do Command Center ────────────────────────────────────────────────
export type ItemDaFila = SupportTicket & { empresa: string | null; sla: VistaSla; proximoPrazo: string | null; aviso: unknown };
const PESO: Record<EstadoSla, number> = { estourado: 0, atencao: 1, no_prazo: 2, pausado: 3, cumprido_atrasado: 4, cumprido: 4 };

export async function filaDoSuporte(o: { incluirResolvidos?: boolean; agora?: Date } = {}): Promise<ItemDaFila[]> {
  const agora = o.agora ?? new Date();
  const where = o.incluirResolvidos ? undefined : and(ne(supportTicketsTable.status, "resolvido"), ne(supportTicketsTable.status, "fechado"));
  const rows = await db.select().from(supportTicketsTable).where(where).orderBy(asc(supportTicketsTable.createdAt)).limit(500);
  const ids = [...new Set(rows.map((r) => r.ownerId).filter((x): x is number => !!x))];
  const nomes = new Map<number, string>();
  if (ids.length) {
    const r = await pool.query(`SELECT id, nome AS name FROM companies WHERE id = ANY($1::int[])`, [ids]).catch(() => ({ rows: [] as { id: number; name: string }[] }));
    for (const c of r.rows as { id: number; name: string }[]) nomes.set(c.id, c.name);
  }
  return rows.map((t) => {
    const sla = slaDoChamado(t, agora);
    const pior = PESO[sla.resposta.estado] <= PESO[sla.resolucao.estado] ? sla.resposta : sla.resolucao;
    const ativo = !t.respondidoEm ? sla.resposta.prazo : sla.resolucao.prazo;
    return { ...t, empresa: t.ownerId ? nomes.get(t.ownerId) ?? null : null, sla, proximoPrazo: ativo, aviso: (((t.alertas as { envios?: unknown[] } | null)?.envios) ?? []).at(-1) ?? null, _peso: PESO[pior.estado] } as ItemDaFila & { _peso: number };
  }).sort((a, b) => (a as { _peso: number })._peso - (b as { _peso: number })._peso
    || (a.proximoPrazo ?? "9").localeCompare(b.proximoPrazo ?? "9"));
}

// ── O checador: aviso aos 80% e no estouro, uma vez só cada ─────────────────
const TEXTO: Record<string, string> = {
  resp80: "80% do prazo de resposta já passou", resp100: "o prazo de RESPOSTA estourou",
  resol80: "80% do prazo de solução já passou", resol100: "o prazo de SOLUÇÃO estourou",
};
/** Grava o resultado do aviso no chamado (lendo o que está lá agora: o checador e a abertura podem se cruzar). */
async function gravarEnvio(id: number, chaves: string[], r: Parameters<typeof registrarEnvio>[2], agora = new Date()): Promise<void> {
  const [atual] = await db.select({ alertas: supportTicketsTable.alertas }).from(supportTicketsTable).where(eq(supportTicketsTable.id, id));
  if (!atual) return;
  await db.update(supportTicketsTable).set({ alertas: registrarEnvio((atual.alertas ?? {}) as Record<string, unknown>, chaves, r, agora) }).where(eq(supportTicketsTable.id, id));
}

export async function verificarSlaDoSuporte(agora = new Date()): Promise<number> {
  const fila = await filaDoSuporte({ agora });
  let enviados = 0;
  for (const t of fila) {
    const { enviar, marcar } = avisosDevidos(t.sla.resposta.estado, t.sla.resolucao.estado, (t.alertas ?? {}) as Record<string, unknown>);
    if (!marcar.length) continue;
    const novo = { ...(t.alertas as object) } as Record<string, unknown>;
    for (const k of marcar) novo[k] = agora.toISOString();
    // Reserva antes de mandar (dois checadores juntos não mandam duas vezes);
    // o resultado de cada canal é gravado depois, e se nada saiu a reserva cai
    // e a próxima volta tenta de novo (registrarEnvio).
    const r = await db.update(supportTicketsTable).set({ alertas: novo })
      .where(and(eq(supportTicketsTable.id, t.id), sql`${supportTicketsTable.alertas}::text = ${JSON.stringify(t.alertas ?? {})}::jsonb::text`)).returning({ id: supportTicketsTable.id });
    if (!r.length || !enviar.length) continue;
    const res = await avisarMasterAdmin({
      titulo: `SLA do chamado #${t.id}`,
      linhas: [`${t.assunto}`, `${t.empresa ?? "sem empresa"} · ${t.sla.plano}${t.sla.critico ? " · URGENTE" : ""}`, ...enviar.map((k) => `⏱ ${TEXTO[k]}`), t.responsavelNome ? `Responsável: ${t.responsavelNome}` : "Sem responsável"],
    });
    // Se não saiu, devolve todas as marcas desta volta (inclusive os 80% marcados junto com o estouro).
    await gravarEnvio(t.id, res.whatsapp || res.email ? enviar : marcar, res.detalhe, agora);
    if (res.whatsapp || res.email) enviados += enviar.length;
  }
  return enviados;
}

let relogio: ReturnType<typeof setInterval> | null = null;
export function ligarChecadorDoSuporte(ms = 5 * 60_000): void {
  if (relogio) return;
  const rodar = () => { verificarSlaDoSuporte().catch((err) => logger.warn({ msg: err instanceof Error ? err.message : String(err) }, "[suporte] o checador do SLA falhou")); };
  relogio = setInterval(rodar, ms);
  relogio.unref?.();
  setTimeout(rodar, 30_000).unref?.();
}

// ── Os chamados de antes do B10 ─────────────────────────────────────────────
/**
 * Uma vez por chamado (só onde falta): os estados antigos viram os novos, a
 * resposta antiga vira a primeira mensagem do suporte, e quem não tem prazo
 * ganha o da régua do plano, contado da abertura. Nada é apagado.
 */
export async function migrarSuporteB10(agora = new Date()): Promise<number> {
  await pool.query(`INSERT INTO support_mensagens (ticket_id, autor, autor_email, do_suporte, texto, created_at)
    SELECT t.id, t.autor, t.autor_email, false, t.mensagem, t.created_at FROM support_tickets t
    WHERE NOT EXISTS (SELECT 1 FROM support_mensagens m WHERE m.ticket_id = t.id)`);
  await pool.query(`INSERT INTO support_mensagens (ticket_id, autor, do_suporte, texto, created_at)
    SELECT t.id, 'Suporte JOE', true, t.resposta, t.updated_at FROM support_tickets t
    WHERE t.resposta IS NOT NULL AND t.resposta <> ''
      AND NOT EXISTS (SELECT 1 FROM support_mensagens m WHERE m.ticket_id = t.id AND m.do_suporte)`);
  const velhos = await db.select().from(supportTicketsTable).where(isNull(supportTicketsTable.responderAte));
  for (const t of velhos) {
    const chave = await chaveDaEmpresa(t.ownerId);
    const p = prazos(t.createdAt, regraSla(chave, t.prioridade));
    const status = statusNovo(t.status);
    const respondido = t.resposta ? t.updatedAt : null;
    const upd: Partial<SupportTicket> = { planoSla: chave, responderAte: p.responderAte, resolverAte: p.resolverAte, status, respondidoEm: respondido };
    if (status === "resolvido") upd.resolvidoEm = t.updatedAt;
    if (status === "aguardando_cliente") { upd.pausadoEm = agora; upd.restanteH = String(agora < p.resolverAte ? horasEntre(agora, p.resolverAte, regraSla(chave, t.prioridade).corrida) : 0); }
    // O que já passou do prazo antes de existir o checador não dispara aviso agora: a fila mostra estourado.
    upd.alertas = { resp80: agora.toISOString(), resp100: agora.toISOString(), resol80: agora.toISOString(), resol100: agora.toISOString(), migrado: true };
    if (agora < p.responderAte) upd.alertas = { migrado: true };
    await db.update(supportTicketsTable).set(upd).where(eq(supportTicketsTable.id, t.id));
  }
  if (velhos.length) logger.info({ chamados: velhos.length }, "[suporte] B10 (#12): chamados antigos com prazo e conversa");
  return velhos.length;
}
