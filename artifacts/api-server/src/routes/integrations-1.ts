import { Router, type IRouter } from "express";
import { db, leadsTable, contactsTable, auditLogsTable, settingsTable } from "@workspace/db";
import { desc, eq } from "drizzle-orm";
import { ownerId } from "../lib/tenant";
import {
  startWppSession,
  disconnectWppSession,
  getWppState,
  isWppConnected,
  sendWppText,
  sendWppImage,
  getWppChats,
  getWppMessages,
  getWppMediaInfo,
  markWppChatRead,
} from "../lib/whatsapp";
import { signMediaToken, MEDIA_TOKEN_TTL_MS } from "../lib/media-token";
import { createReadStream, existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";

// Resolve the app logo the same way app.ts resolves the public dir, so it works
// both in dev (cwd = repo root) and in the Hostinger deploy zip (cwd = b2b-app).
const workspaceRoot = process.cwd().endsWith(path.join("artifacts", "api-server"))
  ? path.resolve(process.cwd(), "../..")
  : process.cwd();
const LOGO_PATH = path.resolve(workspaceRoot, "artifacts/api-server/public/logo.png");

const router: IRouter = Router();

// ── Helper: get current settings (por portal/owner) ──────────────
async function getSettings(oid: number) {
  const rows = await db.select().from(settingsTable).where(eq(settingsTable.ownerId, oid)).orderBy(desc(settingsTable.id)).limit(1);
  return rows[0] ?? null;
}

// ── HubSpot: import leads ─────────────────────────────────────────
// Leads de demonstração entram sempre em "Prospecção" (topo do funil), igual à
// importação real do HubSpot — a equipe qualifica manualmente a partir daí.
const MOCK_HUBSPOT_LEADS = [
  { nome: "Carlos Mendes", empresa: "TechBrasil Corp", email: "carlos@techbrasil.com", valor: 28000, score: 90, estagio: "prospeccao" as const },
  { nome: "Ana Ferreira", empresa: "Inova Soluções", email: "ana@inova.com", valor: 14500, score: 75, estagio: "prospeccao" as const },
  { nome: "Roberto Lima", empresa: "Grupo Nexus", email: "roberto@nexus.com", valor: 42000, score: 95, estagio: "prospeccao" as const },
  { nome: "Mariana Costa", empresa: "Digital Corp", email: "mariana@digital.com", valor: 9800, score: 65, estagio: "prospeccao" as const },
  { nome: "Paulo Silva", empresa: "Inovatech", email: "paulo@inovatech.com", valor: 18200, score: 80, estagio: "prospeccao" as const },
];

router.post("/integrations/pull", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const body = (req.body ?? {}) as { token?: string; demo?: boolean };
  const settings = await getSettings(oid);
  const token = body.token || settings?.hubspotToken;
  let imported = 0;

  // Explicit demo mode (no real data) only when the caller asks for it AND there
  // is no token configured — used purely to seed sample leads for a first look.
  if (body.demo === true && !(token && token.length > 10)) {
    for (const lead of MOCK_HUBSPOT_LEADS) {
      await db.insert(leadsTable).values({ ownerId: oid, ...lead, valor: String(lead.valor), segmento: "Tecnologia" });
      imported++;
    }
    await db.insert(auditLogsTable).values({ ownerId: oid, operador: "Sistema", evento: "HUBSPOT_SIMULACAO", detalhes: `${imported} leads demo importados` });
    res.json({ success: true, imported, message: `${imported} leads de demonstração importados.`, source: "demo" });
    return;
  }

  // No token → do NOT invent fake leads. Tell the user to configure their key.
  if (!token || token.length < 10) {
    res.status(400).json({ success: false, error: "Token HubSpot não configurado. Salve seu token em Integrações para importar negócios reais." });
    return;
  }

  // Real HubSpot deals import.
  const dealsUrl = (props: string): string =>
    `https://api.hubapi.com/crm/v3/objects/deals?limit=50&properties=${props}`;
  const dealHeaders = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

  let response: Response;
  try {
    response = await fetch(dealsUrl("dealname,amount,dealstage,closedate,hs_deal_stage_probability"), { headers: dealHeaders });
    // 400 costuma indicar uma propriedade inexistente no portal do cliente.
    // Tenta novamente apenas com as propriedades essenciais antes de desistir.
    if (response.status === 400) {
      response = await fetch(dealsUrl("dealname,amount,dealstage"), { headers: dealHeaders });
    }
  } catch {
    res.status(502).json({ success: false, error: "Falha de conexão com o HubSpot. Verifique sua internet e tente novamente." });
    return;
  }

  if (!response.ok) {
    const err = (await response.json().catch(() => ({}))) as { message?: string };
    const reason = response.status === 401
      ? "Token HubSpot inválido ou expirado."
      : response.status === 403
        ? "Token sem permissão. Habilite o escopo crm.objects.deals.read no seu Private App."
        : (err.message ? `HubSpot: ${err.message}` : `Erro ao consultar negócios no HubSpot (HTTP ${response.status}).`);
    res.status(response.status).json({ success: false, error: reason });
    return;
  }

  const data = await response.json() as {
    results?: Array<{ properties?: { dealname?: string; amount?: string; dealstage?: string } }>;
  };

  const results = data.results ?? [];
  if (results.length === 0) {
    res.json({ success: true, imported: 0, message: "Nenhum negócio encontrado no HubSpot para importar.", source: "hubspot_api" });
    return;
  }

  // Todo negócio importado do HubSpot entra SEMPRE em "Prospecção", para que a
  // equipe qualifique manualmente dentro do funil do Joe. O estágio de origem
  // no HubSpot é ignorado de propósito (o pedido do cliente é iniciar no topo
  // do funil, não herdar o estágio do HubSpot).
  for (const deal of results) {
    const props = deal.properties;
    if (!props) continue;
    await db.insert(leadsTable).values({
      ownerId: oid,
      nome: props.dealname ?? "Lead HubSpot",
      empresa: `${props.dealname ?? "Empresa"} [HubSpot]`,
      email: null,
      valor: String(parseFloat(props.amount ?? "0") || 5000),
      score: 70,
      estagio: "prospeccao",
      segmento: "Tecnologia",
    });
    imported++;
  }

  await db.insert(auditLogsTable).values({ ownerId: oid, operador: "Sistema", evento: "HUBSPOT_SYNC", detalhes: `${imported} negócios importados da API real HubSpot` });
  res.json({ success: true, imported, message: `${imported} negócios importados do HubSpot!`, source: "hubspot_api" });
});

// ── HubSpot: push single contact ──────────────────────────────────
router.post("/integrations/hubspot/push", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const settings = await getSettings(oid);
  const token = settings?.hubspotToken;
  const { nome, empresa, email, valor } = req.body as { nome?: string; empresa?: string; email?: string; valor?: number };

  if (!token) { res.status(400).json({ error: "Token HubSpot não configurado. Adicione-o nas Configurações." }); return; }

  try {
    const r = await fetch("https://api.hubapi.com/crm/v3/objects/contacts", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ properties: { firstname: nome ?? "", company: empresa ?? "", email: email ?? "", amount: String(valor ?? 0) } }),
    });

    if (r.ok) {
      const d = await r.json() as { id?: string };
      await db.insert(auditLogsTable).values({ ownerId: oid, operador: "Admin", evento: "HUBSPOT_PUSH", detalhes: `Contato ${nome} enviado ao HubSpot (ID: ${d.id ?? "?"})` });
      res.json({ success: true, hubspot_id: d.id });
    } else {
      const err = await r.json() as { message?: string };
      res.status(r.status).json({ error: err.message ?? "Erro HubSpot" });
    }
  } catch (e) {
    res.status(500).json({ error: "Falha de conexão com HubSpot" });
  }
});

// ── HubSpot: check connection status ─────────────────────────────
router.get("/integrations/hubspot/status", async (req, res): Promise<void> => {
  const settings = await getSettings(ownerId(req));
  const token = settings?.hubspotToken;

  if (!token) { res.json({ connected: false, reason: "no_token" }); return; }

  // Validamos com um endpoint real do CRM (compatível com Private App tokens
  // pat-na1-...). O antigo /oauth/v1/access-tokens só funciona com tokens OAuth
  // e retornava 400/401 para Private Apps — daí o "erro 400" que o usuário via.
  try {
    const r = await fetch("https://api.hubapi.com/crm/v3/objects/deals?limit=1", {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (r.ok) {
      res.json({ connected: true });
    } else if (r.status === 403) {
      // Token válido, mas sem o escopo de leitura de negócios.
      res.json({ connected: true, reason: "Habilite o escopo crm.objects.deals.read no seu Private App." });
    } else if (r.status === 401) {
      res.json({ connected: false, reason: "Token inválido ou expirado" });
    } else {
      const err = (await r.json().catch(() => ({}))) as { message?: string };
      res.json({ connected: false, reason: err.message ? `HubSpot: ${err.message}` : `HubSpot respondeu ${r.status}` });
    }
  } catch {
    res.json({ connected: false, reason: "Falha de conexão com o HubSpot" });
  }
});

// ── HubSpot: import the existing CONTACTS database into the CLIENT BASE ──
// Os contatos entram na aba "Contatos" (base de clientes), NÃO diretamente no
// funil (CRM). O usuário decide quais promover para o CRM depois, pelo botão
// "Enviar para o CRM" em cada contato.
router.post("/integrations/hubspot/contacts", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const settings = await getSettings(oid);
  const token = (req.body as { token?: string }).token || settings?.hubspotToken;
  if (!token || token.length < 10) {
    res.status(400).json({ error: "Token HubSpot não configurado. Adicione-o nas Configurações." });
    return;
  }

  const MAX_CONTACTS = 1000;
  const props = "firstname,lastname,email,phone,company,jobtitle,lifecyclestage";

  try {
    // Evita duplicar contatos já existentes na base de clientes (por e-mail).
    const existingRows = await db.select({ email: contactsTable.email }).from(contactsTable).where(eq(contactsTable.ownerId, oid));
    const seen = new Set(
      existingRows.map((r) => (r.email ?? "").trim().toLowerCase()).filter(Boolean),
    );

    let imported = 0, skipped = 0, fetched = 0;
    let after: string | undefined;

    do {
      const url = new URL("https://api.hubapi.com/crm/v3/objects/contacts");
      url.searchParams.set("limit", "100");
      url.searchParams.set("properties", props);
      if (after) url.searchParams.set("after", after);

      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { message?: string };
        res.status(response.status).json({ error: err.message ?? "Erro ao consultar contatos no HubSpot" });
        return;
      }

      const data = (await response.json()) as {
        results?: Array<{ properties?: Record<string, string | null> }>;
        paging?: { next?: { after?: string } };
      };
      const results = data.results ?? [];
      fetched += results.length;

      for (const c of results) {
        const p = c.properties ?? {};
        const email = (p.email ?? "").trim();
        const emailKey = email.toLowerCase();
        if (email && seen.has(emailKey)) { skipped++; continue; }
        if (email) seen.add(emailKey);

        const nome = [p.firstname ?? "", p.lastname ?? ""].map((x) => x.trim()).filter(Boolean).join(" ")
          || null;
        await db.insert(contactsTable).values({
          ownerId: oid,
          empresa: (p.company ?? "").trim() || nome || email || "—",
          nome,
          email: email || null,
          telefone: (p.phone ?? "").trim() || null,
          cargo: (p.jobtitle ?? "").trim() || null,
          observacoes: "Importado do HubSpot",
        });
        imported++;
      }

      after = data.paging?.next?.after;
    } while (after && imported + skipped < MAX_CONTACTS);

    await db.insert(auditLogsTable).values({
      ownerId: oid,
      operador: "Sistema",
      evento: "HUBSPOT_CONTACTS_SYNC",
      detalhes: `${imported} contatos importados do HubSpot para a base de clientes (${skipped} já existentes ignorados, ${fetched} avaliados)`,
    });

    res.json({
      success: true,
      imported,
      skipped,
      fetched,
      message: `${imported} contatos importados para a base de clientes${skipped ? ` · ${skipped} já existiam` : ""}.`,
      source: "hubspot_api",
    });
  } catch {
    res.status(500).json({ error: "Falha de conexão com HubSpot" });
  }
});

// ── WhatsApp Web (QR / Baileys): start session & get QR ───────────
router.post("/whatsapp/connect", async (_req, res): Promise<void> => {
  const state = await startWppSession();
  res.json(state);
});

// ── WhatsApp Web: connection status (poll target) ─────────────────
router.get("/whatsapp/status", async (_req, res): Promise<void> => {
  res.json(getWppState());
});

// ── WhatsApp Web: disconnect / logout ─────────────────────────────
router.post("/whatsapp/disconnect", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const { operador } = req.body as { operador?: string };
  await disconnectWppSession();
  await db.insert(auditLogsTable).values({ ownerId: oid, operador: operador ?? "Sistema", evento: "WHATSAPP_DESCONECTADO", detalhes: "Sessão WhatsApp Web (QR) encerrada" });
  res.json({ success: true });
});

// ── WhatsApp: send message (unified — QR session first, then Cloud API) ──
router.post("/whatsapp/send", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const { to, message, lead_id, operador, withLogo } = req.body as { to?: string; message?: string; lead_id?: number; operador?: string; withLogo?: boolean };

  const phone = String(to ?? "").replace(/\D/g, "");
  if (!phone) { res.status(400).json({ error: "Número de telefone inválido" }); return; }
  if (!message) { res.status(400).json({ error: "Mensagem não pode ser vazia" }); return; }

  // When requested (acessos, contratos, propostas), prepend the app logo as an
  // image with the text as caption so the logo appears above the content.
  const sendLogo = Boolean(withLogo) && existsSync(LOGO_PATH);

  // 1. WhatsApp Web (QR session) has priority when connected.
  let qrError: string | null = null;
  if (isWppConnected()) {
    try {
      const msgId = sendLogo
        ? await sendWppImage(phone, LOGO_PATH, message)
        : await sendWppText(phone, message);
      await db.insert(auditLogsTable).values({ ownerId: oid, operador: operador ?? "Sistema", evento: "WHATSAPP_ENVIADO", detalhes: `WhatsApp enviado para +${phone} via sessão QR${sendLogo ? " (com logo)" : ""} (msg: ${msgId})` });
      res.json({ success: true, channel: "qr", message_id: msgId, to: phone });
      return;
    } catch (err) {
      // Do not fail hard — fall through to the Cloud API when available.
      qrError = (err as Error).message;
    }
  }

  // 2. Fallback to WhatsApp Business Cloud API when credentials are set.
  const settings = await getSettings(oid);
  const token = settings?.wppToken;
  const phoneId = settings?.wppPhoneId;

  if (!token || !phoneId) {
    const reason = qrError
      ? `Falha ao enviar pela sessão QR (${qrError}) e nenhuma Business API configurada.`
      : "Nenhum canal WhatsApp ativo. Conecte via QR Code ou configure a Business API.";
    res.status(400).json({ error: reason });
    return;
  }

  try {
    const r = await fetch(`https://graph.facebook.com/v20.0/${phoneId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: phone,
        type: "text",
        text: { preview_url: false, body: message },
      }),
    });

    const d = await r.json() as { messages?: Array<{ id: string }>; error?: { message: string } };

    if (r.ok && d.messages?.[0]) {
      await db.insert(auditLogsTable).values({ ownerId: oid, operador: operador ?? "Sistema", evento: "WHATSAPP_ENVIADO", detalhes: `WhatsApp enviado para +${phone} via Business API (msg: ${d.messages[0].id})` });
      res.json({ success: true, channel: "api", message_id: d.messages[0].id, to: phone });
    } else {
      res.status(r.status).json({ error: d.error?.message ?? "Erro ao enviar mensagem" });
    }
  } catch {
    res.status(500).json({ error: "Falha de conexão com a API do WhatsApp" });
  }
});

// ── WhatsApp Inbox: list conversations ────────────────────────────
router.get("/whatsapp/chats", async (_req, res): Promise<void> => {
  // 200, não 400: "ainda não conectado" é um estado válido da tela, não um
  // erro de requisição do cliente — o frontend só precisa da lista vazia.
  if (!isWppConnected()) { res.json({ error: "Sessão WhatsApp não conectada", chats: [] }); return; }
  res.json({ chats: getWppChats() });
});

// ── WhatsApp Inbox: messages of one conversation ──────────────────
router.get("/whatsapp/chats/messages", async (req, res): Promise<void> => {
  const jid = String(req.query.jid ?? "");
  if (!jid) { res.status(400).json({ error: "jid obrigatório" }); return; }
  markWppChatRead(jid);
  res.json({ messages: getWppMessages(jid) });
});

// ── WhatsApp Inbox: mint a short-lived media token ────────────────
// Usado por <img>/<video> que não conseguem enviar o cabeçalho Authorization.
// Escopo por owner, expira rápido — o token de sessão NUNCA vai na URL.
router.get("/whatsapp/media-token", (req, res): void => {
  const oid = ownerId(req);
  res.json({ token: signMediaToken(oid), expires_in_ms: MEDIA_TOKEN_TTL_MS });
});

// ── WhatsApp Inbox: stream inline media (images / stickers) ───────
router.get("/whatsapp/media", async (req, res): Promise<void> => {
  const jid = String(req.query.jid ?? "");
  const id = String(req.query.id ?? "");
  if (!jid || !id) { res.status(400).json({ error: "jid e id obrigatórios" }); return; }
  const info = getWppMediaInfo(jid, id);
  if (!info) { res.status(404).json({ error: "Mídia não encontrada" }); return; }
  try {
    await stat(info.path);
  } catch {
    res.status(404).json({ error: "Mídia ainda não baixada" });
    return;
  }
  res.setHeader("Content-Type", info.mime);
  res.setHeader("Cache-Control", "private, max-age=86400");
  createReadStream(info.path).on("error", () => { if (!res.headersSent) res.status(500).end(); }).pipe(res);
});

// ── WhatsApp Inbox: reply within a conversation ───────────────────
router.post("/whatsapp/chats/send", async (req, res): Promise<void> => {
  const { jid, message, operador } = req.body as { jid?: string; message?: string; operador?: string };
  if (!jid) { res.status(400).json({ error: "jid obrigatório" }); return; }
  if (!message) { res.status(400).json({ error: "Mensagem não pode ser vazia" }); return; }
  if (!isWppConnected()) { res.status(400).json({ error: "Sessão WhatsApp não conectada" }); return; }
  const oid = ownerId(req);
  try {
    const msgId = await sendWppText(jid, message);
    await db.insert(auditLogsTable).values({ ownerId: oid, operador: operador ?? "Sistema", evento: "WHATSAPP_ENVIADO", detalhes: `Resposta enviada no inbox para ${jid} (msg: ${msgId})` });
    res.json({ success: true, message_id: msgId });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ── WhatsApp Inbox: mark conversation as read ─────────────────────
router.post("/whatsapp/chats/read", async (req, res): Promise<void> => {
  const { jid } = req.body as { jid?: string };
  if (jid) markWppChatRead(jid);
  res.json({ success: true });
});

// ── WhatsApp: test credentials ────────────────────────────────────
router.post("/whatsapp/test", async (req, res): Promise<void> => {
  const { token, phone_id } = req.body as { token?: string; phone_id?: string };

  const t = token;
  const pid = phone_id;

  if (!t || !pid) { res.status(400).json({ error: "Token e Phone ID são obrigatórios" }); return; }

  try {
    const r = await fetch(`https://graph.facebook.com/v20.0/${pid}`, {
      headers: { Authorization: `Bearer ${t}` },
    });
    const d = await r.json() as { display_phone_number?: string; verified_name?: string; error?: { message: string } };

    if (r.ok) {
      res.json({ success: true, phone_number: d.display_phone_number, name: d.verified_name });
    } else {
      res.json({ success: false, error: d.error?.message ?? "Credenciais inválidas" });
    }
  } catch {
    res.status(500).json({ error: "Erro de conexão com Meta API" });
  }
});

// ── WhatsApp: log manual dispatch ─────────────────────────────────
router.post("/whatsapp/log", async (req, res): Promise<void> => {
  const { lead_id, empresa, telefone, template, operador, mensagem } = req.body as {
    lead_id?: number; empresa?: string; telefone?: string; template?: string; operador?: string; mensagem?: string;
  };
  await db.insert(auditLogsTable).values({
    ownerId: ownerId(req),
    operador: operador ?? "Sistema",
    evento: "WHATSAPP_ENVIADO",
    detalhes: `WhatsApp para ${empresa ?? "—"} (${telefone ?? "—"}) — Template: ${template ?? "custom"}`,
  });
  const phone = String(telefone ?? "").replace(/\D/g, "");
  res.json({ success: true, whatsapp_url: phone ? `https://wa.me/${phone}` : null });
});

export default router;
