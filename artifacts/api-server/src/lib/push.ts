// ─────────────────────────────────────────────────────────────────────────────
// As notificações no celular: os aparelhos, o envio e a fila (as regras em
// lib/push-regras.ts)
//
// O que chega:
//   · o aviso do sino que já existia (o lembrete da reunião na hora dele, o lead
//     quente, o lead esperando aprovação, o pedido de upgrade) — a fila de 30 em
//     30 s pega o que ainda não foi (notifications.push_em nulo) e manda;
//   · os avisos novos — lead do site, lead passado para um vendedor, proposta
//     aberta pelo cliente — saem na hora (notificar);
//   · a mensagem nova no WhatsApp — direto para o celular de quem cuida daquele
//     contato (o vendedor do negócio; sem dono, a gestão), um aviso por conversa
//     a cada 3 minutos.
// Cada pessoa escolhe as categorias em Meu perfil. O aparelho que o serviço diz
// que não existe mais sai sozinho.
// ─────────────────────────────────────────────────────────────────────────────
import http2 from "node:http2";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, pool, notificationsTable, plataformaAjustesTable, pushAparelhosTable, type PushAparelho } from "@workspace/db";
import { logger } from "./logger";
import { pessoasSemDemo } from "./envio-demo";
import { lerAjuste, gravarAjuste, apagarAjuste, esquecerAjustes } from "./ajustes-plataforma";
import { bater, falhou } from "./batimentos";
import { soNoDono } from "./processos";
import {
  APNS_PRODUCAO, APNS_SANDBOX, cabecalhoVapid, cargaApns, cargaWeb, categoriaDoTipo, cifrarWebPush, dadosDoTipo, desfechoApns, desfechoWeb,
  jwtApns, lerPreferencias, mesmoNumero, novaChaveVapid, podeAvisar, quemRecebe, textoCurto, ultimos8,
  type AssinaturaWeb, type Aviso, type Categoria, type Dados, type Desfecho,
} from "./push-regras";

const AJ_VAPID = "push_vapid";
const AJ_APNS = "push_apns";
const AJ_APNS_CHAVE = "push_apns_chave";
const MAX_APARELHOS = 10;
const CONTATO = () => (process.env.APP_URL ?? "").trim().replace(/\/+$/, "") || "https://joeapp.com.br";
// Os testes apontam o Web Push para um serviço de mentira (só esse prefixo, além dos de verdade).
export const enderecoDeTeste = (): string | null => process.env.PUSH_ENDERECO_TESTE || null;

// ── As chaves VAPID do JOE: sorteadas uma vez, na primeira vez que alguém pede ─
let vapid: { publica: string; privada: string } | null = null;
export async function chavesVapid(): Promise<{ publica: string; privada: string }> {
  if (vapid) return vapid;
  let v = await lerAjuste<{ publica?: string; privada?: string }>(AJ_VAPID);
  if (!v?.publica || !v?.privada) {
    // Dois processos podem chegar juntos: grava só se não houver; depois lê o que ficou.
    await db.insert(plataformaAjustesTable).values({ chave: AJ_VAPID, valor: novaChaveVapid() as never, alteradoPor: "JOE" }).onConflictDoNothing();
    esquecerAjustes();
    v = await lerAjuste<{ publica?: string; privada?: string }>(AJ_VAPID);
  }
  if (!v?.publica || !v?.privada) throw new Error("as chaves das notificações não foram criadas");
  vapid = { publica: v.publica, privada: v.privada };
  return vapid;
}

// ── A Apple (APNs) — Command Center › Ajustes & Chaves ──────────────────────
export type ConfigApns = { teamId: string | null; keyId: string | null };
export async function configApns(): Promise<ConfigApns & { chave: boolean; ligado: boolean; bundleId: string }> {
  const c = (await lerAjuste<ConfigApns>(AJ_APNS)) ?? { teamId: null, keyId: null };
  const chave = !!(await lerAjuste<{ chave?: string }>(AJ_APNS_CHAVE))?.chave;
  const bundleId = (await lerAjuste<{ bundleId?: string }>("loja_apple"))?.bundleId || "br.com.joeapp.app";
  return { teamId: c.teamId ?? null, keyId: c.keyId ?? null, chave, ligado: !!(c.teamId && c.keyId && chave), bundleId };
}
export async function gravarConfigApns(mudar: Partial<ConfigApns>, porQuem: string): Promise<void> {
  const atual = (await lerAjuste<ConfigApns>(AJ_APNS)) ?? { teamId: null, keyId: null };
  await gravarAjuste(AJ_APNS, { ...atual, ...mudar }, porQuem);
  jwtGuardado = null;
}
export async function guardarChaveApns(chave: string, porQuem: string): Promise<void> { await gravarAjuste(AJ_APNS_CHAVE, { chave }, porQuem); jwtGuardado = null; }
export async function apagarChaveApns(): Promise<boolean> { jwtGuardado = null; return apagarAjuste(AJ_APNS_CHAVE); }

// O token da Apple vale 1 h e ela pede para não trocar a toda hora: reuso por 40 min.
let jwtGuardado: { jwt: string; em: number; keyId: string } | null = null;
async function tokenApns(): Promise<{ jwt: string; topico: string } | null> {
  const c = await configApns();
  if (!c.ligado) return null;
  const agora = Date.now();
  if (!jwtGuardado || jwtGuardado.keyId !== c.keyId || agora - jwtGuardado.em > 40 * 60_000) {
    const chave = (await lerAjuste<{ chave?: string }>(AJ_APNS_CHAVE))?.chave;
    if (!chave) return null;
    jwtGuardado = { jwt: jwtApns({ teamId: c.teamId!, keyId: c.keyId!, chave, agora: new Date(agora) }), em: agora, keyId: c.keyId! };
  }
  return { jwt: jwtGuardado.jwt, topico: c.bundleId };
}

// ── Os aparelhos de cada pessoa ─────────────────────────────────────────────
async function limitarAparelhos(userId: number): Promise<void> {
  await pool.query(
    `DELETE FROM push_aparelhos WHERE user_id = $1 AND id NOT IN (SELECT id FROM push_aparelhos WHERE user_id = $1 ORDER BY criado_em DESC LIMIT $2)`,
    [userId, MAX_APARELHOS],
  );
}
export async function registrarWeb(o: { userId: number; empresaId: number | null; a: AssinaturaWeb; rotulo: string }): Promise<PushAparelho> {
  const [ap] = await db.insert(pushAparelhosTable)
    .values({ userId: o.userId, empresaId: o.empresaId, tipo: "web", endereco: o.a.endpoint, p256dh: o.a.p256dh, auth: o.a.auth, rotulo: o.rotulo })
    .onConflictDoUpdate({ target: pushAparelhosTable.endereco, set: { userId: o.userId, empresaId: o.empresaId, tipo: "web", p256dh: o.a.p256dh, auth: o.a.auth, rotulo: o.rotulo, falhas: 0 } })
    .returning();
  await limitarAparelhos(o.userId);
  return ap!;
}
export async function registrarApns(o: { userId: number; empresaId: number | null; token: string; rotulo: string }): Promise<PushAparelho> {
  const [ap] = await db.insert(pushAparelhosTable)
    .values({ userId: o.userId, empresaId: o.empresaId, tipo: "apns", endereco: o.token, rotulo: o.rotulo })
    .onConflictDoUpdate({ target: pushAparelhosTable.endereco, set: { userId: o.userId, empresaId: o.empresaId, tipo: "apns", rotulo: o.rotulo, falhas: 0 } })
    .returning();
  await limitarAparelhos(o.userId);
  return ap!;
}
export async function aparelhosDe(userId: number): Promise<PushAparelho[]> {
  return db.select().from(pushAparelhosTable).where(eq(pushAparelhosTable.userId, userId)).orderBy(sql`${pushAparelhosTable.criadoEm} DESC`);
}
export async function removerAparelho(userId: number, o: { id?: number; endereco?: string }): Promise<number> {
  const cond = o.id ? eq(pushAparelhosTable.id, o.id) : o.endereco ? eq(pushAparelhosTable.endereco, o.endereco) : null;
  if (!cond) return 0;
  const r = await db.delete(pushAparelhosTable).where(and(eq(pushAparelhosTable.userId, userId), cond)).returning({ id: pushAparelhosTable.id });
  return r.length;
}

// ── O envio ─────────────────────────────────────────────────────────────────
async function enviarWeb(ap: PushAparelho, aviso: Aviso, categoria: Categoria): Promise<Desfecho> {
  if (!ap.p256dh || !ap.auth) return "remover";
  const v = await chavesVapid();
  const corpo = cifrarWebPush({ p256dh: ap.p256dh, auth: ap.auth, texto: cargaWeb(aviso) });
  const r = await fetch(ap.endereco, {
    method: "POST",
    headers: {
      "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream",
      TTL: categoria === "whatsapp" ? "3600" : "86400", Urgency: categoria === "whatsapp" || categoria === "agenda" ? "high" : "normal",
      Authorization: cabecalhoVapid({ endpoint: ap.endereco, publica: v.publica, privada: v.privada, contato: CONTATO(), agora: new Date() }),
    },
    body: corpo,
    signal: AbortSignal.timeout(10_000),
  });
  await r.arrayBuffer().catch(() => undefined);
  return desfechoWeb(r.status);
}

// Uma conexão HTTP/2 por endereço da Apple, reaproveitada entre os envios.
const sessoesApns = new Map<string, http2.ClientHttp2Session>();
function sessaoApns(base: string): http2.ClientHttp2Session {
  const s = sessoesApns.get(base);
  if (s && !s.closed && !s.destroyed) return s;
  const nova = http2.connect(base);
  nova.on("error", () => { sessoesApns.delete(base); });
  nova.on("goaway", () => { sessoesApns.delete(base); });
  nova.on("close", () => { sessoesApns.delete(base); });
  nova.setTimeout(5 * 60_000, () => { nova.close(); });
  nova.unref();
  sessoesApns.set(base, nova);
  return nova;
}
function pedirApns(base: string, token: string, carga: string, topico: string, jwt: string): Promise<{ status: number; motivo: string | null }> {
  return new Promise((resolve) => {
    let feito = false;
    const fim = (r: { status: number; motivo: string | null }) => { if (!feito) { feito = true; resolve(r); } };
    let req: http2.ClientHttp2Stream;
    try {
      req = sessaoApns(base).request({
        ":method": "POST", ":path": `/3/device/${token}`, authorization: `bearer ${jwt}`, "apns-topic": topico,
        "apns-push-type": "alert", "apns-priority": "10", "apns-expiration": String(Math.floor(Date.now() / 1000) + 86400), "content-type": "application/json",
      });
    } catch (err) { fim({ status: 0, motivo: (err as Error).message }); return; }
    let status = 0, corpo = "";
    req.setTimeout(10_000, () => { try { req.close(http2.constants.NGHTTP2_CANCEL); } catch { /* já fechou */ } fim({ status: 0, motivo: "tempo esgotado" }); });
    req.on("response", (h) => { status = Number(h[":status"]) || 0; });
    req.setEncoding("utf8");
    req.on("data", (d: string) => { if (corpo.length < 2000) corpo += d; });
    req.on("end", () => { let motivo: string | null = null; try { motivo = corpo ? (JSON.parse(corpo).reason ?? null) : null; } catch { /* não é JSON */ } fim({ status, motivo }); });
    req.on("error", (e) => fim({ status: 0, motivo: e.message }));
    req.end(carga);
  });
}
const baseApns = (sandbox: boolean) => sandbox ? (process.env.APNS_URL_SANDBOX || APNS_SANDBOX) : (process.env.APNS_URL || APNS_PRODUCAO);
async function enviarApns(ap: PushAparelho, aviso: Aviso, categoria: Categoria): Promise<Desfecho> {
  const t = await tokenApns();
  if (!t) return "falha"; // a Apple ainda não está ligada no Command Center
  const carga = cargaApns(aviso, categoria);
  const sandbox = ap.ambiente === "sandbox";
  const r = await pedirApns(baseApns(sandbox), ap.endereco, carga, t.topico, t.jwt);
  let d = desfechoApns(r.status, r.motivo, ap.ambiente);
  if (d === "sandbox") {
    const r2 = await pedirApns(baseApns(true), ap.endereco, carga, t.topico, t.jwt);
    d = desfechoApns(r2.status, r2.motivo, "sandbox");
    if (d === "ok") await db.update(pushAparelhosTable).set({ ambiente: "sandbox" }).where(eq(pushAparelhosTable.id, ap.id));
  } else if (d === "ok" && !ap.ambiente) {
    await db.update(pushAparelhosTable).set({ ambiente: sandbox ? "sandbox" : "production" }).where(eq(pushAparelhosTable.id, ap.id));
  }
  if (d === "chave") logger.error({ status: r.status, motivo: r.motivo }, "[push] a Apple recusou a chave de notificações (Team ID, Key ID ou o .p8)");
  return d;
}

/** Manda para os aparelhos; devolve quantos foram e quantos falharam. Tira os que não existem mais. */
async function enviarAosAparelhos(aparelhos: PushAparelho[], aviso: Aviso, categoria: Categoria): Promise<{ enviados: number; falhas: number }> {
  let enviados = 0, falhas = 0;
  for (let i = 0; i < aparelhos.length; i += 10) {
    await Promise.all(aparelhos.slice(i, i + 10).map(async (ap) => {
      let d: Desfecho;
      try { d = ap.tipo === "apns" ? await enviarApns(ap, aviso, categoria) : await enviarWeb(ap, aviso, categoria); }
      catch (err) { d = "falha"; logger.warn({ msg: (err as Error)?.message, tipo: ap.tipo }, "[push] o envio falhou"); }
      if (d === "ok") {
        enviados++; bater("push");
        await db.update(pushAparelhosTable).set({ ultimoEnvioEm: new Date(), falhas: 0 }).where(eq(pushAparelhosTable.id, ap.id)).catch(() => undefined);
      } else if (d === "remover") {
        await db.delete(pushAparelhosTable).where(eq(pushAparelhosTable.id, ap.id)).catch(() => undefined);
      } else {
        falhas++; falhou("push", new Error(d === "chave" ? "chave recusada pelo serviço de push" : "o serviço de push não aceitou"));
        // Dez falhas seguidas: o aparelho sai (a pessoa liga de novo quando quiser).
        await db.update(pushAparelhosTable).set({ falhas: sql`${pushAparelhosTable.falhas} + 1` }).where(eq(pushAparelhosTable.id, ap.id)).catch(() => undefined);
        await db.delete(pushAparelhosTable).where(and(eq(pushAparelhosTable.id, ap.id), sql`${pushAparelhosTable.falhas} >= 10`)).catch(() => undefined);
      }
    }));
  }
  return { enviados, falhas };
}

// ── Quem recebe cada aviso ──────────────────────────────────────────────────
type Pessoa = { id: number; notificacoes: unknown };
async function pessoasDoAviso(empresaId: number, o: { sellerId: number | null; paraDiretoria: boolean }): Promise<Pessoa[]> {
  const q = quemRecebe(o);
  if (q.modo === "vendedor") {
    // O login do vendedor é o que tem o mesmo e-mail do cadastro da Equipe (lib/tenant.ts).
    const { rows } = await pool.query(
      `SELECT u.id, u.notificacoes FROM users u JOIN sellers s ON s.owner_id = u.company_id AND lower(trim(s.email)) = lower(trim(u.email))
        WHERE s.id = $1 AND u.company_id = $2`, [q.sellerId, empresaId]);
    return rows as Pessoa[];
  }
  const papeis = q.modo === "diretoria" ? ["diretor"] : ["diretor", "gestor"];
  const { rows } = await pool.query(`SELECT id, notificacoes FROM users WHERE company_id = $1 AND role = ANY($2::text[])`, [empresaId, papeis]);
  return rows as Pessoa[];
}
// Empresa sem nenhum aparelho ligado: nada a procurar (vale 60 s).
const temAparelhos = new Map<number, { sim: boolean; em: number }>();
async function empresaTemAparelhos(empresaId: number): Promise<boolean> {
  const c = temAparelhos.get(empresaId);
  if (c && Date.now() - c.em < 60_000) return c.sim;
  const { rows } = await pool.query(`SELECT 1 FROM push_aparelhos WHERE empresa_id = $1 LIMIT 1`, [empresaId]);
  temAparelhos.set(empresaId, { sim: rows.length > 0, em: Date.now() });
  return rows.length > 0;
}
export function esquecerAparelhosDaEmpresa(empresaId: number | null): void { if (empresaId) temAparelhos.delete(empresaId); }

async function entregar(pessoas: number[], aviso: Aviso, categoria: Categoria): Promise<{ enviados: number; falhas: number }> {
  if (!pessoas.length) return { enviados: 0, falhas: 0 };
  // Demonstração não manda push para celular de verdade (lib/envio-demo.ts).
  pessoas = await pessoasSemDemo(pessoas, `push: ${aviso.titulo}`);
  if (!pessoas.length) return { enviados: 0, falhas: 0 };
  const aparelhos = await db.select().from(pushAparelhosTable).where(inArray(pushAparelhosTable.userId, pessoas));
  if (!aparelhos.length) return { enviados: 0, falhas: 0 };
  return enviarAosAparelhos(aparelhos, aviso, categoria);
}

/** As pessoas que recebem este tipo de aviso desta empresa, já pela preferência de cada uma. */
async function destinatarios(empresaId: number, o: { sellerId: number | null; paraDiretoria: boolean; categoria: Categoria; exceto?: number | null }): Promise<number[]> {
  if (!(await empresaTemAparelhos(empresaId))) return [];
  const pessoas = await pessoasDoAviso(empresaId, o);
  return pessoas.filter((p) => p.id !== o.exceto && lerPreferencias(p.notificacoes)[o.categoria]).map((p) => p.id);
}

// ── Os avisos novos: o sino e o celular, na hora ────────────────────────────
export type NovoAviso = { empresaId: number; sellerId?: number | null; paraDiretoria?: boolean; tipo: string; titulo: string; mensagem: string; dados?: Dados; exceto?: number | null;
  /** O aviso do vendedor também vai para os celulares da gestão (diretor e gestor): a proposta aceita. */
  tambemGestao?: boolean };
export async function notificar(o: NovoAviso): Promise<void> {
  const dados = dadosDoTipo(o.tipo, o.dados ?? null);
  await db.insert(notificationsTable).values({
    ownerId: o.empresaId, sellerId: o.sellerId ?? null, tipo: o.tipo, titulo: o.titulo.slice(0, 200), mensagem: o.mensagem.slice(0, 500),
    paraDiretoria: !!o.paraDiretoria, dados, pushEm: new Date(),
  });
  // O celular não segura quem pediu: vai em segundo plano.
  void (async () => {
    const categoria = categoriaDoTipo(o.tipo);
    let pessoas = await destinatarios(o.empresaId, { sellerId: o.sellerId ?? null, paraDiretoria: !!o.paraDiretoria, categoria, exceto: o.exceto ?? null });
    if (o.tambemGestao && o.sellerId) {
      const gestao = await destinatarios(o.empresaId, { sellerId: null, paraDiretoria: false, categoria, exceto: o.exceto ?? null });
      pessoas = [...new Set([...pessoas, ...gestao])];
    }
    await entregar(pessoas, { titulo: o.titulo, texto: o.mensagem, dados }, categoria);
  })().catch((err) => logger.warn({ msg: (err as Error)?.message, tipo: o.tipo }, "[push] o aviso não foi para os celulares"));
}

// ── A fila: os avisos do sino que ainda não foram (os lembretes na hora deles) ─
let limpouEm = 0;
export async function despacharPendentes(): Promise<number> {
  if (Date.now() - limpouEm > 30 * 60_000) { limpouEm = Date.now(); await limparAparelhosSemDono(); }
  // Os velhos (mais de 6 h, um servidor que ficou parado) não vão: o sino mostra.
  await pool.query(`UPDATE notifications SET push_em = now() WHERE push_em IS NULL AND coalesce(remind_at, created_at) <= now() - interval '6 hours'`);
  const { rows } = await pool.query(
    `UPDATE notifications SET push_em = now() WHERE id IN (
        SELECT id FROM notifications WHERE push_em IS NULL AND (remind_at IS NULL OR remind_at <= now())
        ORDER BY id LIMIT 200 FOR UPDATE SKIP LOCKED)
     RETURNING id, owner_id, seller_id, tipo, titulo, mensagem, para_diretoria, dados`,
  );
  let n = 0;
  for (const r of rows as Array<{ owner_id: number | null; seller_id: number | null; tipo: string; titulo: string; mensagem: string | null; para_diretoria: boolean; dados: Dados | null }>) {
    if (!r.owner_id) continue;
    try {
      const categoria = categoriaDoTipo(r.tipo);
      const pessoas = await destinatarios(r.owner_id, { sellerId: r.seller_id, paraDiretoria: r.para_diretoria, categoria });
      const e = await entregar(pessoas, { titulo: r.titulo, texto: r.mensagem ?? "", dados: dadosDoTipo(r.tipo, r.dados) }, categoria);
      n += e.enviados;
    } catch (err) { logger.warn({ msg: (err as Error)?.message }, "[push] um aviso da fila não foi"); }
  }
  return n;
}

// ── A mensagem nova no WhatsApp ─────────────────────────────────────────────
const ultimosAvisos = new Map<string, number>();
const leadsPorTelefone = new Map<string, { lead: { id: number; sellerId: number | null; nome: string | null; empresa: string | null } | null; em: number }>();
async function leadDoTelefone(empresaId: number, telefone: string) {
  const chave = `${empresaId}:${ultimos8(telefone)}`;
  const c = leadsPorTelefone.get(chave);
  if (c && Date.now() - c.em < 5 * 60_000) return c.lead;
  const { rows } = await pool.query(
    `SELECT id, seller_id, nome, empresa, telefone FROM leads WHERE owner_id = $1 AND telefone IS NOT NULL
       AND right(regexp_replace(telefone, '\\D', '', 'g'), 8) = $2 ORDER BY updated_at DESC LIMIT 10`,
    [empresaId, ultimos8(telefone)],
  );
  const l = (rows as Array<{ id: number; seller_id: number | null; nome: string | null; empresa: string | null; telefone: string }>).find((x) => mesmoNumero(x.telefone, telefone));
  const lead = l ? { id: l.id, sellerId: l.seller_id, nome: l.nome, empresa: l.empresa } : null;
  leadsPorTelefone.set(chave, { lead, em: Date.now() });
  if (leadsPorTelefone.size > 5000) leadsPorTelefone.clear();
  return lead;
}
export async function avisarMensagemDoWhatsapp(o: { empresaId: number; telefone: string; nome?: string | null; resumo: string; conversa: string }): Promise<void> {
  if (!o.empresaId || ultimos8(o.telefone).length < 8) return;
  if (!(await empresaTemAparelhos(o.empresaId))) return;
  const lead = await leadDoTelefone(o.empresaId, o.telefone);
  const pessoas = await destinatarios(o.empresaId, { sellerId: lead?.sellerId ?? null, paraDiretoria: false, categoria: "whatsapp" });
  const agora = Date.now();
  const quem = pessoas.filter((id) => podeAvisar(ultimosAvisos, `${id}:${ultimos8(o.telefone)}`, agora, 3 * 60_000));
  if (!quem.length) return;
  const nome = textoCurto(o.nome || lead?.nome || lead?.empresa || `+${String(o.telefone).replace(/\D/g, "")}`, 40);
  await entregar(quem, { titulo: `WhatsApp · ${nome}`, texto: o.resumo, dados: { aba: "whatsapp", conversa: o.conversa }, tag: `wpp-${ultimos8(o.telefone)}` }, "whatsapp");
}

/** "Mandar um teste": para todos os aparelhos da pessoa, sem olhar as preferências. */
export async function testar(userId: number): Promise<{ aparelhos: number; enviados: number; falhas: number }> {
  const aparelhos = await aparelhosDe(userId);
  const e = await enviarAosAparelhos(aparelhos, { titulo: "JOE", texto: "Notificações ligadas: é assim que os avisos chegam neste aparelho.", dados: { aba: "dashboard" }, tag: "joe-teste" }, "avisos");
  return { aparelhos: aparelhos.length, ...e };
}

/** Command Center: quantos aparelhos de cada tipo, e a Apple. */
export async function retratoDoPush() {
  const { rows } = await pool.query(`SELECT tipo, count(*)::int AS n, count(*) FILTER (WHERE ultimo_envio_em > now() - interval '7 days')::int AS ativos FROM push_aparelhos GROUP BY tipo`);
  const por = Object.fromEntries((rows as Array<{ tipo: string; n: number; ativos: number }>).map((r) => [r.tipo, { aparelhos: r.n, ativos7d: r.ativos }]));
  const apns = await configApns();
  return {
    web: por.web ?? { aparelhos: 0, ativos7d: 0 }, apns: por.apns ?? { aparelhos: 0, ativos7d: 0 },
    apple: { team_id: apns.teamId, key_id: apns.keyId, chave: apns.chave, ligado: apns.ligado, bundle_id: apns.bundleId },
  };
}

// ── A fila de 30 em 30 s, no processo dono ──────────────────────────────────
let relogio: NodeJS.Timeout | null = null;
export function iniciarFilaDoPush(): void {
  if (relogio) return;
  const rodar = () => {
    if (!soNoDono("notificacoes")) return;
    despacharPendentes()
      .then(() => bater("notificacoes"))
      .catch((err) => { falhou("notificacoes", err); logger.warn({ msg: (err as Error)?.message }, "[push] a fila falhou — tento na próxima"); });
  };
  // PUSH_FILA_MS: só os testes encurtam a volta da fila.
  const volta = Number(process.env.PUSH_FILA_MS) > 0 ? Number(process.env.PUSH_FILA_MS) : 30_000;
  setTimeout(rodar, Math.min(20_000, volta)).unref?.();
  relogio = setInterval(rodar, volta);
  relogio.unref?.();
}

/** Os aparelhos de quem não existe mais (a conta saiu por outro caminho). */
export async function limparAparelhosSemDono(): Promise<void> {
  await pool.query(`DELETE FROM push_aparelhos a WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = a.user_id)`);
}
