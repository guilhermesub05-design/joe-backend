// ─────────────────────────────────────────────────────────────────────────────
// O Google Agenda + Meet (as regras em lib/google-agenda-regras.ts)
//
// A plataforma tem um app OAuth no Google Cloud (GOOGLE_OAUTH_CLIENT_ID e
// GOOGLE_OAUTH_CLIENT_SECRET, no hPanel). Cada pessoa conecta a própria conta
// Google em Agenda & Reuniões; a reunião marcada no JOE vira, na agenda de quem
// atende (o vendedor responsável; sem a conta dele, a de quem marcou), um
// evento com o link do Meet e o convite ao cliente. Mudou a reunião, muda o
// evento; cancelou ou apagou, o evento sai. Se o Google falhar, a reunião fica
// salva no JOE com o motivo, e dá para tentar de novo.
//
// Os tokens ficam no servidor e nunca voltam para a tela nem vão para o log.
// GOOGLE_AGENDA_TESTE_URL troca os endereços do Google (só os testes).
// ─────────────────────────────────────────────────────────────────────────────
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, pool, googleAgendaContasTable, meetingsTable, type GoogleAgendaConta, type Meeting } from "@workspace/db";
import { logger } from "./logger";
import {
  assinarEstado, lerEstado, urlDeAutorizacao, emailDoIdToken, corpoDoEvento, meetDoEvento, mensagemDoErroDoGoogle,
} from "./google-agenda-regras";

const PRAZO_MS = 12_000;
export class ErroDoGoogle extends Error {
  status: number;
  /** Para a volta do consentimento: a tela mostra a frase dela pelo código (nada de texto no endereço). */
  codigo: string;
  constructor(status: number, mensagem: string, codigo = "falha") { super(mensagem); this.status = status; this.codigo = codigo; }
}

function enderecos() {
  const t = process.env.GOOGLE_AGENDA_TESTE_URL?.trim().replace(/\/+$/, "");
  return t
    ? { auth: `${t}/auth`, token: `${t}/token`, revogar: `${t}/revoke`, api: `${t}/calendar/v3` }
    : { auth: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token", revogar: "https://oauth2.googleapis.com/revoke", api: "https://www.googleapis.com/calendar/v3" };
}
export function configDoGoogle(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim(), clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}
const segredo = () => process.env.SESSION_SECRET?.trim() || "";
export const enderecoDeRetorno = (base: string) => process.env.GOOGLE_OAUTH_REDIRECT_URI?.trim() || `${base.replace(/\/+$/, "")}/api/google/agenda/retorno`;

// ── Conectar ────────────────────────────────────────────────────────────────
export function linkParaConectar(usuario: number, empresa: number, base: string): string {
  const c = configDoGoogle();
  if (!c) throw new ErroDoGoogle(503, "A conexão com o Google Agenda ainda não foi configurada no servidor do JOE.");
  if (!segredo()) throw new ErroDoGoogle(503, "O servidor está sem SESSION_SECRET: não dá para conectar com segurança.");
  return urlDeAutorizacao({ base: enderecos().auth, clientId: c.clientId, redirect: enderecoDeRetorno(base), estado: assinarEstado(segredo(), usuario, empresa) });
}

async function pedirToken(campos: Record<string, string>): Promise<Record<string, unknown>> {
  let r: Response;
  try {
    r = await fetch(enderecos().token, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams(campos).toString(), signal: AbortSignal.timeout(PRAZO_MS),
    });
  } catch { throw new ErroDoGoogle(502, "Não consegui falar com o Google agora. Tente de novo em instantes."); }
  let j: Record<string, unknown> = {};
  try { j = (await r.json()) as Record<string, unknown>; } catch { /* vazio */ }
  if (!r.ok) throw new ErroDoGoogle(r.status === 400 && j.error === "invalid_grant" ? 409 : 502, mensagemDoErroDoGoogle(r.status, j));
  return j;
}

// O mesmo "state" não vale duas vezes (o voltar do navegador, um link repetido).
const usados = new Map<string, number>();
export async function concluirConexao(estado: unknown, codigo: unknown, base: string): Promise<{ email: string | null }> {
  const c = configDoGoogle();
  if (!c) throw new ErroDoGoogle(503, "A conexão com o Google Agenda não está configurada.");
  const e = lerEstado(segredo(), estado);
  if (!e) throw new ErroDoGoogle(400, "O pedido de conexão venceu ou não é deste navegador. Toque em \"Conectar Google Agenda\" de novo.", "vencido");
  const agora = Date.now();
  for (const [k, ate] of usados) if (ate < agora) usados.delete(k);
  if (usados.has(e.n)) throw new ErroDoGoogle(400, "Este pedido de conexão já foi usado. Toque em \"Conectar Google Agenda\" de novo.", "vencido");
  usados.set(e.n, e.e);
  const code = String(codigo ?? "");
  if (!code || code.length > 2000) throw new ErroDoGoogle(400, "O Google não devolveu a autorização.");
  const t = await pedirToken({ code, client_id: c.clientId, client_secret: c.clientSecret, redirect_uri: enderecoDeRetorno(base), grant_type: "authorization_code" });
  const refresh = typeof t.refresh_token === "string" ? t.refresh_token : null;
  if (!refresh) throw new ErroDoGoogle(400, "O Google não mandou a autorização permanente. Toque em \"Conectar Google Agenda\" de novo e aceite todas as permissões.", "sem_permanente");
  const escopos = String(t.scope ?? "");
  if (escopos && !escopos.includes("calendar.events")) throw new ErroDoGoogle(400, "A permissão da agenda não foi marcada. Conecte de novo e marque \"Ver e editar eventos\".", "sem_agenda");
  const email = emailDoIdToken(t.id_token);
  const expira = new Date(Date.now() + Math.max(60, Number(t.expires_in ?? 3600) - 60) * 1000);
  await db.insert(googleAgendaContasTable).values({
    userId: e.u, ownerId: e.o, email, refreshToken: refresh, accessToken: typeof t.access_token === "string" ? t.access_token : null, expiraEm: expira, ativo: true, erro: null,
  }).onConflictDoUpdate({
    target: googleAgendaContasTable.userId,
    set: { ownerId: e.o, email, refreshToken: refresh, accessToken: typeof t.access_token === "string" ? t.access_token : null, expiraEm: expira, ativo: true, erro: null, conectadoEm: new Date(), atualizadoEm: new Date() },
  });
  await pool.query(`INSERT INTO audit_logs (owner_id, operador, evento, detalhes) VALUES ($1, (SELECT name FROM users WHERE id = $2), 'GOOGLE_AGENDA_CONECTADO', $3)`,
    [e.o, e.u, `Google Agenda conectado${email ? `: ${email}` : ""}.`]).catch(() => undefined);
  return { email };
}

export async function situacaoDaConta(usuario: number) {
  const [c] = await db.select().from(googleAgendaContasTable).where(eq(googleAgendaContasTable.userId, usuario)).limit(1);
  return { disponivel: !!configDoGoogle(), conectado: !!(c?.ativo && c.refreshToken), email: c?.email ?? null, erro: c && !c.ativo ? c.erro : null };
}

export async function desconectar(usuario: number): Promise<void> {
  const [c] = await db.select().from(googleAgendaContasTable).where(eq(googleAgendaContasTable.userId, usuario)).limit(1);
  if (!c) return;
  if (c.refreshToken) {
    await fetch(`${enderecos().revogar}?token=${encodeURIComponent(c.refreshToken)}`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, signal: AbortSignal.timeout(PRAZO_MS) }).catch(() => undefined);
  }
  await db.delete(googleAgendaContasTable).where(eq(googleAgendaContasTable.userId, usuario));
}

// ── Falar com a agenda ──────────────────────────────────────────────────────
async function tokenDe(c: GoogleAgendaConta, renovar = false): Promise<string> {
  if (!renovar && c.accessToken && c.expiraEm && c.expiraEm.getTime() > Date.now() + 30_000) return c.accessToken;
  const cfg = configDoGoogle();
  if (!cfg || !c.refreshToken) throw new ErroDoGoogle(409, "O Google Agenda não está conectado.");
  try {
    const t = await pedirToken({ refresh_token: c.refreshToken, client_id: cfg.clientId, client_secret: cfg.clientSecret, grant_type: "refresh_token" });
    const novo = String(t.access_token ?? "");
    const expira = new Date(Date.now() + Math.max(60, Number(t.expires_in ?? 3600) - 60) * 1000);
    await db.update(googleAgendaContasTable).set({ accessToken: novo, expiraEm: expira, atualizadoEm: new Date() }).where(eq(googleAgendaContasTable.userId, c.userId));
    c.accessToken = novo; c.expiraEm = expira;
    return novo;
  } catch (err) {
    if (err instanceof ErroDoGoogle && err.status === 409) {
      // A autorização caiu (revogada ou expirada): a conta fica desligada, com o motivo na tela.
      await db.update(googleAgendaContasTable).set({ ativo: false, erro: err.message, accessToken: null, atualizadoEm: new Date() }).where(eq(googleAgendaContasTable.userId, c.userId));
    }
    throw err;
  }
}
async function chamar<T>(c: GoogleAgendaConta, metodo: "POST" | "PATCH" | "DELETE", caminho: string, corpo?: unknown): Promise<T | null> {
  for (let tentativa = 0; tentativa < 2; tentativa++) {
    const token = await tokenDe(c, tentativa > 0);
    let r: Response;
    try {
      r = await fetch(`${enderecos().api}${caminho}`, {
        method: metodo, headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(corpo ? { "Content-Type": "application/json" } : {}) },
        body: corpo ? JSON.stringify(corpo) : undefined, signal: AbortSignal.timeout(PRAZO_MS),
      });
    } catch { throw new ErroDoGoogle(502, "Não consegui falar com o Google agora. Tente de novo em instantes."); }
    if (r.status === 401 && tentativa === 0) continue; // o token venceu antes da hora: renova e tenta de novo
    if (r.status === 204 || (metodo === "DELETE" && (r.status === 200 || r.status === 410 || r.status === 404))) return null;
    let j: unknown = null;
    try { j = await r.json(); } catch { /* vazio */ }
    if (!r.ok) throw new ErroDoGoogle(r.status, mensagemDoErroDoGoogle(r.status, j));
    return j as T;
  }
  throw new ErroDoGoogle(401, mensagemDoErroDoGoogle(401, null));
}

async function contaAtiva(usuario: number | null): Promise<GoogleAgendaConta | null> {
  if (!usuario) return null;
  const [c] = await db.select().from(googleAgendaContasTable).where(and(eq(googleAgendaContasTable.userId, usuario), eq(googleAgendaContasTable.ativo, true))).limit(1);
  return c && c.refreshToken ? c : null;
}
/** O login do vendedor responsável (o cadastro da Equipe com o mesmo e-mail, na mesma empresa). */
async function usuarioDoVendedor(empresa: number, vendedor: number | null): Promise<number | null> {
  if (!vendedor) return null;
  const { rows } = await pool.query(
    `SELECT u.id FROM sellers s JOIN users u ON u.company_id = s.owner_id AND lower(trim(u.email)) = lower(trim(s.email))
      WHERE s.id = $1 AND s.owner_id = $2 LIMIT 1`, [vendedor, empresa]);
  return (rows[0] as { id: number } | undefined)?.id ?? null;
}

export type ResultadoDoGoogle = { ok: boolean; meet: string | null; convidou: boolean; erro: string | null; agenda: string | null };

/**
 * Põe a reunião no Google Agenda (cria, muda ou tira). Devolve null quando não
 * há Google para essa reunião (a plataforma sem o app OAuth, ninguém conectado
 * ou a pessoa desmarcou). Nunca lança: falha vira { ok: false, erro } e fica
 * gravada na reunião.
 */
export async function sincronizarReuniao(empresa: number, m: Meeting, o: { criador: number | null; quer: boolean; convidar: boolean }): Promise<ResultadoDoGoogle | null> {
  if (!configDoGoogle()) return null;
  const tirar = !o.quer || m.status === "cancelada";
  try {
    if (tirar) {
      if (!m.googleEventoId) return null;
      await apagarEvento(empresa, m);
      return { ok: true, meet: null, convidou: false, erro: null, agenda: null };
    }
    // A agenda: a do evento que já existe; senão, a do vendedor; senão, a de quem marcou.
    const conta = (m.googleConta ? await contaAtiva(m.googleConta) : null)
      ?? await contaAtiva(await usuarioDoVendedor(empresa, m.sellerId)) ?? await contaAtiva(o.criador);
    if (!conta) {
      if (m.googleEventoId) {
        const erro = "A conta Google da agenda deste evento foi desconectada.";
        await db.update(meetingsTable).set({ googleErro: erro }).where(eq(meetingsTable.id, m.id));
        return { ok: false, meet: m.googleMeet, convidou: false, erro, agenda: null };
      }
      return null;
    }
    const { rows } = m.leadId ? await pool.query(`SELECT nome, empresa, email FROM leads WHERE id = $1 AND owner_id = $2`, [m.leadId, empresa]) : { rows: [] };
    const lead = rows[0] as { nome?: string; empresa?: string; email?: string } | undefined;
    const convidado = o.convidar && lead?.email && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(lead.email) ? lead.email.trim().toLowerCase() : null;
    const corpo = corpoDoEvento({
      titulo: m.titulo, descricao: m.descricao, local: m.local, inicio: new Date(m.scheduledAt), duracaoMin: m.duracaoMinutos,
      convidado, cliente: lead ? (lead.empresa || lead.nome || null) : null, criarMeet: !m.googleMeet, pedido: `joe-${m.id}-${randomUUID().slice(0, 8)}`,
    });
    const q = "?conferenceDataVersion=1&sendUpdates=all";
    const ev = m.googleEventoId && m.googleConta === conta.userId
      ? await chamar<Record<string, unknown>>(conta, "PATCH", `/calendars/primary/events/${encodeURIComponent(m.googleEventoId)}${q}`, corpo)
      : await chamar<Record<string, unknown>>(conta, "POST", `/calendars/primary/events${q}`, corpo);
    const id = typeof ev?.id === "string" ? ev.id : m.googleEventoId;
    const meet = meetDoEvento(ev) ?? m.googleMeet;
    await db.update(meetingsTable).set({ googleEventoId: id, googleMeet: meet, googleConta: conta.userId, googleConvidou: !!convidado, googleErro: null })
      .where(eq(meetingsTable.id, m.id));
    return { ok: true, meet, convidou: !!convidado, erro: null, agenda: conta.email };
  } catch (err) {
    const erro = (err instanceof ErroDoGoogle ? err.message : "Não consegui falar com o Google agora.").slice(0, 300);
    if (!(err instanceof ErroDoGoogle)) logger.warn({ reuniao: m.id, msg: String((err as Error)?.message ?? "").slice(0, 200) }, "[google agenda] a reunião não foi para o Google");
    await db.update(meetingsTable).set({ googleErro: erro }).where(eq(meetingsTable.id, m.id)).catch(() => undefined);
    return { ok: false, meet: m.googleMeet, convidou: false, erro, agenda: null };
  }
}

/** Tira o evento da agenda (a reunião apagada ou cancelada). O Google avisa os convidados. */
export async function apagarEvento(empresa: number, m: Pick<Meeting, "id" | "googleEventoId" | "googleConta">): Promise<void> {
  if (!m.googleEventoId || !m.googleConta || !configDoGoogle()) return;
  const conta = await contaAtiva(m.googleConta);
  if (!conta || conta.ownerId !== empresa) return;
  await chamar(conta, "DELETE", `/calendars/primary/events/${encodeURIComponent(m.googleEventoId)}?sendUpdates=all`);
  await db.update(meetingsTable).set({ googleEventoId: null, googleMeet: null, googleConvidou: false, googleErro: null }).where(eq(meetingsTable.id, m.id)).catch(() => undefined);
}
