import { Router, type IRouter } from "express";
import { db, leadsTable, contactsTable, auditLogsTable, settingsTable } from "@workspace/db";
import { desc, eq } from "drizzle-orm";
import { ownerId } from "../lib/tenant";
import { exigeRecurso } from "../lib/plano";
import { alcance } from "../lib/alcance";
import { crmPorTelefone } from "../lib/crm-contexto";
import { getModel, geminiUserError } from "../lib/gemini";
import { lerRespostaDaIa, pedidoDoVendedor, respostaAtual } from "../lib/email-ia-regras";
import { SISTEMA_WHATSAPP, montarPedidoDoWhatsapp } from "../lib/whatsapp-ia-regras";
import { db as dbJoe, companiesTable as empresasJoe } from "@workspace/db";
import { eq as igual } from "drizzle-orm";
import {
  startWppSession,
  disconnectWppSession,
  getWppState,
  isWppConnected,
  sendWppText,
  sendWppImage,
  getWppChats,
  ressincronizarAgenda,
  getWppMessages,
  getWppMediaInfo,
  markWppChatRead,
} from "../lib/whatsapp";
import { oficialAtiva } from "../lib/whatsapp-oficial";
import { qrNoPlano, canalDaEmpresa, AVISO_RISCO_QR } from "../lib/whatsapp-canal";
import { MENSAGENS } from "../lib/whatsapp-canal-regras";
import { souDono } from "../lib/processos";
import { estadoNoBanco, marcarDesconectada, pedirAoDono } from "../lib/whatsapp-ponte";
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

// As duas importações antigas do HubSpot deram lugar ao assistente "Importar
// dados (HubSpot / CSV)" (routes/migracao.ts): a de negócios trazia só 50, com
// nome e valor inventados ("[HubSpot]", R$ 5.000), e as duas duplicavam a cada
// clique. Quem ainda chamar (uma tela antiga aberta) recebe o caminho novo.
const IMPORTACAO_NOVA = "A importação do HubSpot agora é pelo botão \"Importar dados (HubSpot / CSV)\", no Kanban ou em Contatos: traz contatos e negócios com as datas originais, as etapas e os proprietários, sem duplicar.";

// O token do HubSpot deixou de sair em texto no GET /settings — de lá vem a
// máscara "••••••••". O front reenvia o que recebeu, então estas duas rotas
// precisam saber ignorar a máscara e usar o token guardado no banco. Sem
// isto, a importação passaria a responder "token não configurado" para quem
// tem o token configurado: a máscara tem 8 caracteres e o piso é 10.
const MASCARA_SEGREDO = "••••••••";
function tokenDoCorpo(v: unknown): string | null {
  const t = typeof v === "string" ? v.trim() : "";
  return t && t !== MASCARA_SEGREDO ? t : null;
}

router.post("/integrations/pull", (_req, res): void => {
  res.status(410).json({ success: false, error: IMPORTACAO_NOVA });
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

// ── HubSpot: a base de contatos → o assistente de migração ─────────
router.post("/integrations/hubspot/contacts", (_req, res): void => {
  res.status(410).json({ success: false, error: IMPORTACAO_NOVA });
});

// ── WhatsApp Web (QR / Baileys): start session & get QR ───────────
router.post("/whatsapp/connect", exigeRecurso("whatsapp"), async (req, res): Promise<void> => {
  const oid = ownerId(req);
  // Issue #6: o QR só nos planos de entrada e no Custom, e só depois de aceito o aviso de risco.
  // Revisão do #32: Pro e Scale não abrem QR em hipótese nenhuma (nem com a oficial ligada).
  if (!(await qrNoPlano(oid))) {
    res.status(409).json({ error: MENSAGENS.qr_fora_do_plano, oficialNecessaria: true });
    return;
  }
  if ((req.body ?? {}).aceiteRisco !== true) {
    res.status(400).json({ error: "Leia e aceite o aviso da conexão por QR antes de gerar o código.", aviso: AVISO_RISCO_QR, precisaAceite: true });
    return;
  }
  await db.insert(auditLogsTable).values({ ownerId: oid, operador: req.user?.name ?? "Sistema", evento: "WHATSAPP_QR_RISCO_ACEITO", detalhes: `Aceitou o aviso da conexão por QR: ${AVISO_RISCO_QR}` }).catch(() => undefined);
  // Este processo não tem o WhatsApp (e não alcança o dono): o pedido vai pelo
  // banco, o dono conecta em segundos, e a tela acompanha pelo status.
  if (!souDono()) {
    await pedirAoDono(oid, "conectar");
    res.json({ status: "connecting", qr: null, number: null, name: null, lastError: null, pedido: true });
    return;
  }
  const state = await startWppSession(oid, true); // alguém clicou na tela (melhorias-95)
  res.json(state);
});

// ── WhatsApp Web: connection status (poll target) ─────────────────
router.get("/whatsapp/status", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  // Issue #6: junto do estado, o que a empresa pode fazer (QR no plano? agente e campanha exigem a oficial).
  const canal = await canalDaEmpresa(oid, oficialAtiva(oid)).then((c) => ({ ...c, avisoRisco: AVISO_RISCO_QR })).catch(() => null);
  // A API oficial ligada: conectada, de qualquer processo (não depende da sessão do QR).
  if (oficialAtiva(oid)) { res.json({ ...getWppState(oid), canal }); return; }
  // Este processo não é o dono do WhatsApp: o estado vem do que o dono publicou
  // no banco (whatsapp-ponte.ts) — o QR code aparece não importa quem atenda.
  if (!souDono()) {
    const st = await estadoNoBanco(oid).catch(() => ({ status: "connecting", qr: null, number: null, name: null, lastError: null }));
    res.json({ ...st, canal });
    return;
  }
  res.json({ ...getWppState(oid), canal });
});

// ── WhatsApp Web: disconnect / logout ─────────────────────────────
router.post("/whatsapp/disconnect", exigeRecurso("whatsapp"), async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const { operador } = req.body as { operador?: string };
  if (!souDono()) {
    // Pelo banco: o dono desconecta em segundos (whatsapp-ponte.ts).
    await pedirAoDono(oid, "desconectar");
  } else {
    await disconnectWppSession(oid);
    await marcarDesconectada(oid).catch(() => undefined);
  }
  await db.insert(auditLogsTable).values({ ownerId: oid, operador: req.user?.name ?? "Sistema", evento: "WHATSAPP_DESCONECTADO", detalhes: "Sessão WhatsApp Web (QR) encerrada" });
  res.json({ success: true });
});

// ── WhatsApp: send message (unified — QR session first, then Cloud API) ──
router.post("/whatsapp/send", exigeRecurso("whatsapp"), async (req, res): Promise<void> => {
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
  if (isWppConnected(oid)) {
    try {
      const msgId = sendLogo
        ? await sendWppImage(oid, phone, LOGO_PATH, message)
        : await sendWppText(oid, phone, message);
      const canal = oficialAtiva(oid) ? "oficial" : "qr";
      await db.insert(auditLogsTable).values({ ownerId: oid, operador: req.user?.name ?? "Sistema", evento: "WHATSAPP_ENVIADO", detalhes: `WhatsApp enviado para +${phone} via ${canal === "oficial" ? "API oficial" : "sessão QR"}${sendLogo ? " (com logo)" : ""} (msg: ${msgId})` });
      res.json({ success: true, channel: canal, message_id: msgId, to: phone });
      return;
    } catch (err) {
      // Do not fail hard — fall through to the Cloud API when available.
      qrError = (err as Error).message;
    }
  }

  // 2. Nenhum canal: a sessão do QR caiu (ou nunca foi lida) e a API oficial não está ligada.
  //    (A oficial, quando ligada, já respondeu acima: isWppConnected é verdade e o envio vai pela Meta.)
  res.status(400).json({
    error: qrError
      ? `Não consegui enviar pelo WhatsApp (${qrError}).`
      : "Nenhum canal WhatsApp ativo. Conecte pelo QR Code ou ligue a API oficial em WhatsApp › API oficial.",
  });
});

// ── WhatsApp Inbox: list conversations ────────────────────────────
router.get("/whatsapp/chats", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  // 200, não 400: "ainda não conectado" é um estado válido da tela, não um
  // erro de requisição do cliente — o frontend só precisa da lista vazia.
  if (!isWppConnected(oid)) { res.json({ error: "Sessão WhatsApp não conectada", chats: [] }); return; }
  res.json({ chats: await getWppChats(oid) });
});

// ── WhatsApp Inbox: puxar de novo a lista de contatos ─────────────
// O nome salvo na sua agenda chega uma vez só, no pareamento. Se ele se
// perdeu, este botão pede o retrato completo de volta — sem QR, sem
// desconectar. Ver ressincronizarAgenda() em lib/whatsapp.ts.
router.post("/whatsapp/contatos/ressincronizar", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  // Na API oficial não há agenda de celular para puxar: as conversas já estão no banco.
  if (oficialAtiva(oid)) { res.json({ ok: true, contatos: 0, chats: await getWppChats(oid) }); return; }
  const r = await ressincronizarAgenda(oid);
  if (!r.ok) { res.status(409).json({ error: r.motivo ?? "não foi possível ressincronizar" }); return; }
  res.json({ ok: true, contatos: r.contatos, chats: await getWppChats(oid) });
});

// ── WhatsApp Inbox: messages of one conversation ──────────────────
router.get("/whatsapp/chats/messages", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const jid = String(req.query.jid ?? "");
  if (!jid) { res.status(400).json({ error: "jid obrigatório" }); return; }
  markWppChatRead(oid, jid);
  res.json({ messages: await getWppMessages(oid, jid) });
});

// ── O JOE responde no WhatsApp (melhorias-63) ─────────────────────
// As últimas mensagens da conversa e o que o CRM sabe do contato (achado pelo telefone, com o mesmo alcance do Kanban)
// vão para a IA; a resposta volta para a caixa de texto e quem envia é a pessoa. Gasta os créditos de IA (402 sem saldo).
router.post("/whatsapp/joe-responde", exigeRecurso("whatsapp"), async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const b = (req.body ?? {}) as Record<string, unknown>;
  const jid = typeof b.jid === "string" ? b.jid.trim().slice(0, 120) : "";
  if (!jid) { res.status(400).json({ error: "Abra uma conversa primeiro." }); return; }
  if (/@g\.us$/.test(jid)) { res.status(400).json({ error: "O JOE responde nas conversas com uma pessoa, não em grupos." }); return; }
  const msgs = await Promise.resolve(getWppMessages(oid, jid)).catch(() => []);
  if (!msgs.length) { res.status(400).json({ error: "Ainda não há mensagens nesta conversa para o JOE ler." }); return; }
  const model = getModel({ chaveOpenAi: req.iaChaveOpenAi, generationConfig: { responseMimeType: "application/json", temperature: 0.5 }, systemInstruction: SISTEMA_WHATSAPP });
  if (!model) { res.status(503).json({ error: "A IA do JOE não está configurada no servidor." }); return; }
  const telefone = jid.replace(/@.*$/, "");
  const [crm, minha] = await Promise.all([
    crmPorTelefone(oid, alcance(req), /@lid$/.test(jid) ? "" : telefone),
    dbJoe.select({ nome: empresasJoe.nome }).from(empresasJoe).where(igual(empresasJoe.id, oid)).limit(1).then((r) => r[0]?.nome ?? "").catch(() => ""),
  ]);
  const nome = typeof b.nome === "string" ? b.nome.replace(/\s+/g, " ").trim().slice(0, 80) : "";
  const vendedor = req.user?.name ?? "";
  const pedido = pedidoDoVendedor(b.pedido);
  const numero = /^\d{10,15}$/.test(telefone) ? `+${telefone}` : "";
  try {
    const result = await model.generateContent(montarPedidoDoWhatsapp({
      hoje: new Date(), vendedor, empresa: minha, contato: [crm.negocio?.nome || crm.cliente?.nome || nome, numero ? `(${numero})` : ""].filter(Boolean).join(" "),
      conversa: msgs.map((m) => ({ fromMe: !!m.fromMe, text: String(m.text ?? ""), ts: Number(m.ts) || Date.now(), mediaType: (m as { mediaType?: string }).mediaType })),
      negocio: crm.negocio, outroVendedor: crm.outro, cliente: crm.cliente ? { nome: crm.cliente.nome ?? "", empresa: crm.cliente.empresa } : null,
      propostas: crm.propostas, historico: crm.historico, pedido, atual: pedido ? respostaAtual(b.atual) : "",
    }));
    const r = lerRespostaDaIa(result.response.text(), vendedor);
    if (!r) { res.status(502).json({ error: "O JOE não conseguiu escrever a resposta agora. Tente de novo." }); return; }
    const n = crm.negocio;
    res.json({
      ...r,
      contexto: {
        negocio: n ? { id: n.id, nome: n.nome, empresa: n.empresa, etapa: n.etapa, valor: n.valor } : null,
        outro: crm.outro, cliente: crm.cliente ? { id: crm.cliente.id, nome: crm.cliente.nome } : null,
        propostas: crm.propostas.length, historico: crm.historico.length, mensagens: Math.min(msgs.length, 30),
      },
    });
  } catch (err) {
    req.log.warn({ msg: err instanceof Error ? err.message : String(err) }, "[joe-responde whatsapp] a IA falhou");
    const ge = geminiUserError(err, "O JOE não conseguiu escrever a resposta agora. Tente de novo.");
    res.status(ge.status).json({ error: ge.error });
  }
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
  const oid = ownerId(req);
  const jid = String(req.query.jid ?? "");
  const id = String(req.query.id ?? "");
  if (!jid || !id) { res.status(400).json({ error: "jid e id obrigatórios" }); return; }
  const info = getWppMediaInfo(oid, jid, id);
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
router.post("/whatsapp/chats/send", exigeRecurso("whatsapp"), async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const { jid, message, operador } = req.body as { jid?: string; message?: string; operador?: string };
  if (!jid) { res.status(400).json({ error: "jid obrigatório" }); return; }
  if (!message) { res.status(400).json({ error: "Mensagem não pode ser vazia" }); return; }
  if (!isWppConnected(oid)) { res.status(400).json({ error: "Sessão WhatsApp não conectada" }); return; }
  try {
    const msgId = await sendWppText(oid, jid, message);
    await db.insert(auditLogsTable).values({ ownerId: oid, operador: req.user?.name ?? "Sistema", evento: "WHATSAPP_ENVIADO", detalhes: `Resposta enviada no inbox para ${jid} (msg: ${msgId})` });
    res.json({ success: true, message_id: msgId });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

// ── WhatsApp Inbox: mark conversation as read ─────────────────────
router.post("/whatsapp/chats/read", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const { jid } = req.body as { jid?: string };
  if (jid) markWppChatRead(oid, jid);
  res.json({ success: true });
});

// ── WhatsApp: test credentials ────────────────────────────────────
router.post("/whatsapp/test", exigeRecurso("whatsapp"), async (req, res): Promise<void> => {
  const { token, phone_id } = req.body as { token?: string; phone_id?: string };

  const t = token;
  const pid = phone_id;

  if (!t || !pid) { res.status(400).json({ error: "Token e Phone ID são obrigatórios" }); return; }

  try {
    const r = await fetch(`https://graph.facebook.com/v23.0/${pid}`, {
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
    operador: req.user?.name ?? "Sistema",
    evento: "WHATSAPP_ENVIADO",
    detalhes: `WhatsApp para ${empresa ?? "—"} (${telefone ?? "—"}) — Template: ${template ?? "custom"}`,
  });
  const phone = String(telefone ?? "").replace(/\D/g, "");
  res.json({ success: true, whatsapp_url: phone ? `https://wa.me/${phone}` : null });
});

export default router;
