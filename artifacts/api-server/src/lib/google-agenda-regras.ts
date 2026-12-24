// ─────────────────────────────────────────────────────────────────────────────
// As regras do Google Agenda + Meet (sem banco e sem rede; o resto mora em
// lib/google-agenda.ts). Cada pessoa conecta a própria conta Google (OAuth 2.0,
// "web server app"): o JOE guarda a autorização permanente (refresh token) e,
// com ela, cria na agenda dela o evento da reunião, com o link do Meet e o
// convite ao cliente.
//
// Documentação do Google (outubro/2026): o escopo calendar.events basta para
// criar, mudar e apagar eventos; o Meet sai com conferenceData.createRequest
// (conferenceSolutionKey "hangoutsMeet") e conferenceDataVersion=1; sendUpdates
// =all faz o Google mandar o convite (e as mudanças) aos convidados.
// ─────────────────────────────────────────────────────────────────────────────
import { createHmac, timingSafeEqual, randomBytes } from "node:crypto";

export const ESCOPOS = ["openid", "email", "https://www.googleapis.com/auth/calendar.events"];
export const FUSO = "America/Sao_Paulo";

// ── O "state" do OAuth: quem pediu, de qual empresa, até quando (assinado) ──
export type Estado = { u: number; o: number; e: number; n: string };
const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64url");
export function assinarEstado(segredo: string, usuario: number, empresa: number, agora = Date.now(), validadeMs = 10 * 60_000): string {
  const corpo = b64(JSON.stringify({ u: usuario, o: empresa, e: agora + validadeMs, n: randomBytes(9).toString("base64url") } satisfies Estado));
  return `${corpo}.${createHmac("sha256", segredo).update(corpo).digest("base64url")}`;
}
export function lerEstado(segredo: string, estado: unknown, agora = Date.now()): Estado | null {
  const s = String(estado ?? "");
  const [corpo, assinatura] = s.split(".");
  if (!corpo || !assinatura || s.split(".").length !== 2 || !segredo) return null;
  const certa = Buffer.from(createHmac("sha256", segredo).update(corpo).digest("base64url"));
  const veio = Buffer.from(assinatura);
  if (certa.length !== veio.length || !timingSafeEqual(certa, veio)) return null;
  try {
    const e = JSON.parse(Buffer.from(corpo, "base64url").toString("utf8")) as Estado;
    if (!Number.isSafeInteger(e.u) || !Number.isSafeInteger(e.o) || typeof e.n !== "string" || !(e.e > agora)) return null;
    return e;
  } catch { return null; }
}

export function urlDeAutorizacao(o: { base: string; clientId: string; redirect: string; estado: string }): string {
  const q = new URLSearchParams({
    client_id: o.clientId, redirect_uri: o.redirect, response_type: "code", scope: ESCOPOS.join(" "),
    access_type: "offline", prompt: "consent", include_granted_scopes: "true", state: o.estado,
  });
  return `${o.base}?${q.toString()}`;
}

/** O e-mail da conta, de dentro do id_token que veio direto do Google (pela conexão segura). */
export function emailDoIdToken(t: unknown): string | null {
  const partes = String(t ?? "").split(".");
  if (partes.length !== 3) return null;
  try {
    const p = JSON.parse(Buffer.from(partes[1]!, "base64url").toString("utf8")) as { email?: unknown };
    const e = String(p.email ?? "").trim().toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) ? e.slice(0, 160) : null;
  } catch { return null; }
}

// ── O evento ────────────────────────────────────────────────────────────────
export const duracaoValida = (v: unknown): number => { const n = Math.trunc(Number(v)); return n >= 15 && n <= 480 ? n : 60; };
export function corpoDoEvento(o: {
  titulo: string; descricao: string | null; local: string | null; inicio: Date; duracaoMin: number;
  convidado: string | null; cliente: string | null; criarMeet: boolean; pedido: string;
}): Record<string, unknown> {
  const fim = new Date(o.inicio.getTime() + duracaoValida(o.duracaoMin) * 60_000);
  const descricao = [o.descricao, o.cliente ? `Cliente: ${o.cliente}` : null, "Agendado pelo JOE."].filter(Boolean).join("\n\n");
  return {
    summary: o.titulo.slice(0, 300), description: descricao.slice(0, 4000), ...(o.local ? { location: o.local.slice(0, 300) } : {}),
    start: { dateTime: o.inicio.toISOString(), timeZone: FUSO }, end: { dateTime: fim.toISOString(), timeZone: FUSO },
    attendees: o.convidado ? [{ email: o.convidado }] : [],
    ...(o.criarMeet ? { conferenceData: { createRequest: { requestId: o.pedido, conferenceSolutionKey: { type: "hangoutsMeet" } } } } : {}),
    reminders: { useDefault: true },
  };
}
/** O link do Meet do evento (hangoutLink, ou a entrada de vídeo da conferência). */
export function meetDoEvento(ev: unknown): string | null {
  const e = (ev && typeof ev === "object" ? ev : {}) as { hangoutLink?: unknown; conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] } };
  const ok = (u: unknown) => (typeof u === "string" && /^https:\/\/meet\.google\.com\/[a-z0-9-]{6,40}$/i.test(u) ? u : null);
  return ok(e.hangoutLink) ?? ok((e.conferenceData?.entryPoints ?? []).find((p) => p?.entryPointType === "video")?.uri) ?? null;
}

export function mensagemDoErroDoGoogle(status: number, corpo: unknown): string {
  const c = (corpo ?? {}) as { error?: unknown; error_description?: unknown };
  if (c.error === "invalid_grant") return "O Google retirou a autorização da agenda (ela foi revogada ou expirou). Conecte o Google Agenda de novo.";
  const e = (c.error && typeof c.error === "object" ? c.error : {}) as { message?: unknown };
  if (status === 401) return "O Google não aceitou a autorização da agenda. Conecte o Google Agenda de novo.";
  if (status === 403) return "O Google recusou: a agenda não deu permissão para criar eventos. Conecte de novo e marque a permissão da agenda.";
  if (status === 404) return "O evento não existe mais no Google Agenda.";
  if (status === 429) return "O Google pediu para esperar um pouco (muitos pedidos). Tente de novo em instantes.";
  const m = typeof e.message === "string" ? e.message : typeof c.error_description === "string" ? c.error_description : "";
  return (m ? `O Google recusou: ${m}` : `O Google não respondeu como esperado (HTTP ${status}).`).slice(0, 300);
}
