// ─────────────────────────────────────────────────────────────────────────────
// A captura de leads dos ANÚNCIOS (as regras em lib/anuncios-regras.ts)
//
//   POST /captura/anuncios/:chave   público: o Zapier/Make/n8n (Meta Lead Ads),
//                                   o webhook do Google Ads e o do RD Station
//   GET  /anuncios/captura          o endereço e o que já chegou (gestão)
//   POST /anuncios/captura/chave    gerar ou trocar a chave (gestão)
//
// O lead entra na primeira etapa do Kanban, sem vendedor, com a origem e a
// campanha; a gestão recebe o aviso. O mesmo e-mail ou telefone não vira
// negócio repetido: a conversão nova entra na timeline do negócio que já
// existe e quem cuida dele recebe o aviso. A chave só cria leads: nada se lê
// por aqui.
// ─────────────────────────────────────────────────────────────────────────────
import { Router, type IRouter, type Request, type Response } from "express";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import { db, pool, capturaAnunciosTable, leadsTable, boardListsTable, auditLogsTable, leadHistoryTable, type CapturaAnuncios } from "@workspace/db";
import { ownerId } from "../lib/tenant";
import { ehGestao, type Papel } from "../lib/permissoes";
import { exigeRecurso } from "../lib/plano";
import { enderecoDoLink } from "../lib/esqueci-senha";
import { ipDoPedido } from "../lib/trilha-regras";
import { notificar } from "../lib/push";
import { logger } from "../lib/logger";
import { leadsDoAnuncio, chaveDoTelefone, type LeadDoAnuncio } from "../lib/anuncios-regras";

// ── O endereço público ──────────────────────────────────────────────────────
export const anunciosPublicoRouter: IRouter = Router();
type Janela = { n: number; ate: number };
const porIp = new Map<string, Janela>(), porChave = new Map<string, Janela>();
function estourou(mapa: Map<string, Janela>, k: string, max: number, ms: number): boolean {
  const agora = Date.now();
  const j = mapa.get(k);
  if (!j || j.ate < agora) { mapa.set(k, { n: 1, ate: agora + ms }); if (mapa.size > 20_000) mapa.clear(); return false; }
  return ++j.n > max;
}
// O mesmo lead repetido pela ferramenta (o Zapier e o Google tentam de novo): não vira duas entradas.
const vistos = new Map<string, { em: number; id: number; novo: boolean }>();
function jaVisto(k: string): { id: number; novo: boolean } | null {
  const v = vistos.get(k);
  if (!v || Date.now() - v.em > 24 * 3_600_000) return null;
  return v;
}
const RE_CHAVE = /^anu_[A-Za-z0-9_-]{20,64}$/;

async function criarOuSomar(oid: number, l: LeadDoAnuncio): Promise<{ id: number; novo: boolean }> {
  const fone = chaveDoTelefone(l.telefone) ?? "";
  // O mesmo contato (e-mail ou telefone) já está no Kanban da empresa?
  const { rows } = await pool.query(
    `WITH t AS (
       SELECT id, seller_id, nome, lower(coalesce(email, '')) AS e,
              CASE WHEN length(d) IN (12, 13) AND left(d, 2) = '55' THEN substr(d, 3) ELSE d END AS n
         FROM (SELECT id, seller_id, nome, email, regexp_replace(coalesce(telefone, ''), '\\D', '', 'g') AS d FROM leads WHERE owner_id = $1) x)
     SELECT id, seller_id, nome FROM t
      WHERE ($2 <> '' AND e = $2) OR ($3 <> '' AND length(n) IN (10, 11) AND left(n, 2) || right(n, 8) = $3)
      ORDER BY id DESC LIMIT 1`, [oid, l.email ?? "", fone]);
  const existe = rows[0] as { id: number; seller_id: number | null; nome: string } | undefined;
  const campanha = l.utmCampaign ? ` — campanha ${l.utmCampaign}` : "";
  if (existe) {
    await db.insert(leadHistoryTable).values({
      ownerId: oid, leadId: existe.id, tipo: "conversao", operador: l.origem,
      titulo: `Nova conversão: ${l.origem}${campanha}`,
      descricao: [`${l.nome}${l.email ? ` · ${l.email}` : ""}${l.telefone ? ` · ${l.telefone}` : ""}`, l.mensagem].filter(Boolean).join("\n").slice(0, 2000),
    });
    void notificar({
      empresaId: oid, sellerId: existe.seller_id, tipo: "lead_conversao", titulo: `Lead voltou: ${existe.nome}`,
      mensagem: `Converteu de novo pelo ${l.origem}${campanha}. Bom momento para falar com ele.`, dados: { aba: "kanban", lead: existe.id },
    }).catch(() => undefined);
    return { id: existe.id, novo: false };
  }
  const [lista] = await db.select({ id: boardListsTable.id }).from(boardListsTable).where(eq(boardListsTable.ownerId, oid)).orderBy(asc(boardListsTable.position), asc(boardListsTable.id)).limit(1);
  const [lead] = await db.insert(leadsTable).values({
    ownerId: oid, nome: l.nome, empresa: l.empresa, email: l.email, telefone: l.telefone, valor: "0", score: 70,
    estagio: "prospeccao", listId: lista?.id ?? null, sellerId: null, origem: l.origem,
    obs: [l.cargo ? `Cargo: ${l.cargo}` : null, l.mensagem].filter(Boolean).join("\n") || null,
    utmSource: l.utmSource, utmMedium: l.utmMedium, utmCampaign: l.utmCampaign, utmContent: l.utmContent, utmTerm: l.utmTerm,
  }).returning({ id: leadsTable.id });
  await db.insert(auditLogsTable).values({ ownerId: oid, operador: `${l.origem} (captura)`, evento: "LEAD_CAPTURADO", detalhes: `Lead do anúncio: ${l.nome}${campanha} (${l.origem}).` });
  void notificar({
    empresaId: oid, tipo: "lead_novo", titulo: `Lead novo do ${l.origem}: ${l.empresa || l.nome}`,
    mensagem: `${l.nome}${l.empresa && l.empresa !== l.nome ? ` · ${l.empresa}` : ""}${campanha}`, dados: { aba: "kanban", lead: lead!.id },
  }).catch(() => undefined);
  return { id: lead!.id, novo: true };
}

anunciosPublicoRouter.post("/captura/anuncios/:chave", async (req, res): Promise<void> => {
  const chave = String(req.params.chave ?? "");
  if (!RE_CHAVE.test(chave)) { res.status(404).json({ error: "Endereço de captura inválido." }); return; }
  const ip = ipDoPedido({ remoto: req.socket?.remoteAddress ?? null, encaminhado: req.headers["x-forwarded-for"] }) ?? "?";
  if (estourou(porIp, ip, 600, 10 * 60_000) || estourou(porChave, chave, 1200, 60 * 60_000)) { res.status(429).json({ error: "Muitos envios seguidos. Tente de novo em alguns minutos." }); return; }
  const [conta] = await db.select().from(capturaAnunciosTable).where(eq(capturaAnunciosTable.chave, chave)).limit(1);
  if (!conta) { res.status(404).json({ error: "Endereço de captura inválido ou trocado: copie o endereço novo no JOE (Integrações)." }); return; }
  const corpo = (req.body ?? {}) as Record<string, unknown>;
  // O Google manda a chave configurada no formulário de leads: tem de ser a mesma do endereço.
  if (typeof corpo.google_key === "string" && corpo.google_key) {
    const a = Buffer.from(corpo.google_key), b = Buffer.from(chave);
    if (a.length !== b.length || !timingSafeEqual(a, b)) { res.status(401).json({ error: "A chave do Google Ads não confere com a do JOE." }); return; }
  }
  const lido = leadsDoAnuncio(corpo, req.query.origem);
  if (!lido.ok) { res.status(400).json({ error: lido.erro }); return; }
  const oid = conta.ownerId;
  if (lido.teste) {
    await db.update(capturaAnunciosTable).set({ ultimoTesteEm: new Date(), atualizadoEm: new Date() }).where(eq(capturaAnunciosTable.ownerId, oid));
    res.json({ ok: true, teste: true });
    return;
  }
  const feitos: { id: number; novo: boolean }[] = [];
  let contados = 0; // o repetido pela ferramenta não conta de novo
  try {
    for (const l of lido.leads) {
      const k = l.externo ? `${oid}:${l.fonte}:${l.externo}` : null;
      const visto = k ? jaVisto(k) : null;
      if (visto) { feitos.push(visto); continue; }
      const r = await criarOuSomar(oid, l);
      contados++;
      if (k) { vistos.set(k, { em: Date.now(), ...r }); if (vistos.size > 20_000) vistos.clear(); }
      feitos.push(r);
    }
  } catch (err) {
    logger.warn({ msg: String((err as Error)?.message ?? "").slice(0, 200), empresa: oid }, "[anúncios] o lead não entrou — a ferramenta tenta de novo");
    res.status(500).json({ error: "Não consegui gravar o lead agora. Tente de novo." });
    return;
  }
  await db.update(capturaAnunciosTable).set({
    total: sql`${capturaAnunciosTable.total} + ${contados}`, ultimoEm: new Date(), ultimoOrigem: lido.leads[0]?.origem ?? null, atualizadoEm: new Date(),
  }).where(eq(capturaAnunciosTable.ownerId, oid));
  res.json({ ok: true, leads: feitos.map((f) => ({ id: f.id, novo: f.novo })) });
});

// ── A tela (Integrações) ────────────────────────────────────────────────────
const router: IRouter = Router();
const base = (req: Request) => enderecoDoLink({ appUrl: process.env.APP_URL, host: req.get("host"), protocolo: req.protocol });
function daGestao(req: Request, res: Response): boolean {
  if (ehGestao(req.user?.role as Papel)) return true;
  res.status(403).json({ error: "O endereço de captura dos anúncios é da gestão (diretor ou gestor)." });
  return false;
}
function situacao(req: Request, c: CapturaAnuncios | null) {
  const url = c ? `${base(req).replace(/\/+$/, "")}/api/captura/anuncios/${c.chave}` : null;
  return {
    chave: c?.chave ?? null,
    enderecos: url ? { meta: `${url}?origem=meta`, google: `${url}?origem=google`, rd: `${url}?origem=rd`, outro: url } : null,
    total: c?.total ?? 0, ultimo_em: c?.ultimoEm ?? null, ultimo_origem: c?.ultimoOrigem ?? null, ultimo_teste_em: c?.ultimoTesteEm ?? null,
  };
}
router.get("/anuncios/captura", exigeRecurso("integracoes"), async (req, res): Promise<void> => {
  if (!daGestao(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  const [c] = await db.select().from(capturaAnunciosTable).where(eq(capturaAnunciosTable.ownerId, ownerId(req))).limit(1);
  res.json(situacao(req, c ?? null));
});
router.post("/anuncios/captura/chave", exigeRecurso("integracoes"), async (req, res): Promise<void> => {
  if (!daGestao(req, res)) return;
  if (req.visitandoPortal) { res.status(403).json({ error: "Visitando o portal de um cliente, não dá para trocar a chave dele." }); return; }
  const oid = ownerId(req);
  const chave = `anu_${randomBytes(24).toString("base64url")}`;
  const [c] = await db.insert(capturaAnunciosTable).values({ ownerId: oid, chave })
    .onConflictDoUpdate({ target: capturaAnunciosTable.ownerId, set: { chave, atualizadoEm: new Date() } }).returning();
  await db.insert(auditLogsTable).values({ ownerId: oid, operador: req.user?.name ?? "Gestão", evento: "CAPTURA_ANUNCIOS_CHAVE", detalhes: "Endereço de captura dos anúncios gerado (os endereços antigos deixaram de valer)." });
  res.json(situacao(req, c!));
});

export default router;
