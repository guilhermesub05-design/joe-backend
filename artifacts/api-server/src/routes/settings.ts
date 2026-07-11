import { Router, type IRouter } from "express";
import { db, settingsTable, auditLogsTable } from "@workspace/db";
import { desc, eq, and, or, isNotNull } from "drizzle-orm";
import { ownerId, isAdmin, getPlatformOwnerId } from "../lib/tenant";
import { isEmailConfiguredForOwner, sendEmailForOwner } from "../lib/email";
import { configureGeminiKeys } from "../lib/gemini";

const router: IRouter = Router();

const DEFAULT_SETTINGS = {
  color: "#2563eb",
  photo: null as string | null,
  pbi_url: null as string | null,
  price_standard: 199,
  price_pro: 499,
  plan: "free",
  meta_mensal: 50000,
  mrr: 0,
  custo_marketing: 5000,
  meta_leads: 0,
  meta_reunioes: 0,
  wpp_token: null as string | null,
  wpp_phone_id: null as string | null,
  wpp_waba_id: null as string | null,
  hubspot_token: null as string | null,
  meta_ads_token: null as string | null,
  google_ads_token: null as string | null,
  email_provider: null as string | null,
  email_user: null as string | null,
  email_from: null as string | null,
  email_host: null as string | null,
  email_port: null as number | null,
  email_configured: false,
  gemini_configured: false,
  gemini_fallback_configured: false,
  channels_label: "Canais",
  modules: { roleta: true, powerbi: true, disparo: true, automacao: true },
};

// Máscara usada quando o cliente carrega settings — a senha real nunca sai do
// servidor, então uma senha igual à máscara significa "não mudou".
const SECRET_MASK = "••••••••";

// Verdadeiro só quando o valor é uma senha real digitada (não vazia, não máscara).
function isRealSecret(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const t = v.trim();
  return !!t && t !== SECRET_MASK;
}

// Atualiza um campo secreto (chave/token). Ausente = mantém; máscara = mantém;
// vazio/null = limpa; qualquer outro valor = grava o novo segredo.
function secretUpdate(present: boolean, val: unknown, current: string | null): string | null {
  if (!present) return current;
  if (val === null) return null;
  if (typeof val === "string") {
    const t = val.trim();
    if (t === "") return null;
    if (t === SECRET_MASK) return current;
    return t;
  }
  return current;
}

// Normaliza o provedor de e-mail para um dos valores aceitos.
function normProvider(v: unknown): string | null {
  const p = String(v ?? "").trim().toLowerCase();
  if (p === "gmail" || p === "outlook" || p === "smtp") return p;
  return null;
}

function mapSettings(s: typeof settingsTable.$inferSelect) {
  return {
    color: s.color,
    photo: s.photo,
    pbi_url: s.pbiUrl,
    price_standard: s.priceStandard,
    price_pro: s.pricePro,
    plan: s.plan,
    meta_mensal: s.metaMensal,
    mrr: parseFloat(s.mrr),
    custo_marketing: parseFloat(s.custoMarketing),
    meta_leads: s.metaLeads,
    meta_reunioes: s.metaReunioes,
    wpp_token: s.wppToken,
    wpp_phone_id: s.wppPhoneId,
    wpp_waba_id: s.wppWabaId,
    hubspot_token: s.hubspotToken,
    meta_ads_token: s.metaAdsToken,
    google_ads_token: s.googleAdsToken,
    email_provider: s.emailProvider,
    email_user: s.emailUser,
    email_from: s.emailFrom,
    email_host: s.emailHost,
    email_port: s.emailPort,
    // Nunca devolve a senha em texto — apenas indica se há uma salva.
    email_configured: !!(s.emailProvider && s.emailUser && s.emailPass),
    // Chaves Gemini nunca saem do servidor — apenas indica se estão configuradas.
    gemini_configured: !!s.geminiKey,
    gemini_fallback_configured: !!s.geminiFallbackKey,
    channels_label: s.channelsLabel,
    modules: {
      roleta: s.modulesRoleta,
      powerbi: s.modulesPowerbi,
      disparo: s.modulesDisparo,
      automacao: s.modulesAutomacao,
    },
  };
}

// Busca a linha de settings do portal (owner) atual.
async function getOwnerSettings(oid: number) {
  const rows = await db
    .select()
    .from(settingsTable)
    .where(eq(settingsTable.ownerId, oid))
    .orderBy(desc(settingsTable.id))
    .limit(1);
  return rows[0] ?? null;
}

router.get("/settings", async (req, res): Promise<void> => {
  const e = await getOwnerSettings(ownerId(req));
  if (!e) { res.json(DEFAULT_SETTINGS); return; }
  res.json(mapSettings(e));
});

router.post("/settings", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const admin = isAdmin(req);

  const b = (req.body ?? {}) as Record<string, unknown>;
  const has = (k: string): boolean => Object.prototype.hasOwnProperty.call(b, k);

  const e = await getOwnerSettings(oid);

  // Partial merge: só sobrescreve uma coluna quando a chave está presente no
  // corpo da requisição. Chaves ausentes preservam o valor atual (ou o default
  // quando não há linha ainda). Evita que salvar parcialmente apague os demais
  // campos (ex.: salvar o WhatsApp sem reenviar o token HubSpot).
  const modules = b.modules as { roleta?: boolean; powerbi?: boolean; disparo?: boolean; automacao?: boolean } | undefined;
  const numOr = (v: unknown, fallback: number): string => {
    const n = typeof v === "number" ? v : parseFloat(String(v));
    return String(Number.isFinite(n) ? n : fallback);
  };
  const intOr = (v: unknown, fallback: number): number => {
    const n = typeof v === "number" ? v : parseInt(String(v), 10);
    return Number.isFinite(n) ? n : fallback;
  };

  const updateData = {
    ownerId: oid,
    color: has("color") ? ((b.color as string) || "#2563eb") : (e?.color ?? "#2563eb"),
    photo: has("photo") ? ((b.photo as string) || null) : (e?.photo ?? null),
    pbiUrl: has("pbi_url") ? ((b.pbi_url as string) || null) : (e?.pbiUrl ?? null),
    priceStandard: has("price_standard") ? ((b.price_standard as number) ?? 199) : (e?.priceStandard ?? 199),
    pricePro: has("price_pro") ? ((b.price_pro as number) ?? 499) : (e?.pricePro ?? 499),
    // O plano só pode ser alterado por um administrador (define quem é Pro).
    plan: (admin && has("plan"))
      ? (["free", "standard", "pro"].includes(b.plan as string) ? (b.plan as string) : (e?.plan ?? "free"))
      : (e?.plan ?? "free"),
    metaMensal: has("meta_mensal") ? intOr(b.meta_mensal, 50000) : (e?.metaMensal ?? 50000),
    mrr: has("mrr") ? numOr(b.mrr, 0) : (e?.mrr ?? "0"),
    custoMarketing: has("custo_marketing") ? numOr(b.custo_marketing, 5000) : (e?.custoMarketing ?? "5000"),
    metaLeads: has("meta_leads") ? intOr(b.meta_leads, 0) : (e?.metaLeads ?? 0),
    metaReunioes: has("meta_reunioes") ? intOr(b.meta_reunioes, 0) : (e?.metaReunioes ?? 0),
    modulesRoleta: has("modules") ? (modules?.roleta ?? e?.modulesRoleta ?? true) : (e?.modulesRoleta ?? true),
    modulesPowerbi: has("modules") ? (modules?.powerbi ?? e?.modulesPowerbi ?? true) : (e?.modulesPowerbi ?? true),
    modulesDisparo: has("modules") ? (modules?.disparo ?? e?.modulesDisparo ?? true) : (e?.modulesDisparo ?? true),
    modulesAutomacao: has("modules") ? (modules?.automacao ?? e?.modulesAutomacao ?? true) : (e?.modulesAutomacao ?? true),
    wppToken: has("wpp_token") ? ((b.wpp_token as string) || null) : (e?.wppToken ?? null),
    wppPhoneId: has("wpp_phone_id") ? ((b.wpp_phone_id as string) || null) : (e?.wppPhoneId ?? null),
    wppWabaId: has("wpp_waba_id") ? ((b.wpp_waba_id as string) || null) : (e?.wppWabaId ?? null),
    hubspotToken: has("hubspot_token") ? ((b.hubspot_token as string) || null) : (e?.hubspotToken ?? null),
    metaAdsToken: has("meta_ads_token") ? ((b.meta_ads_token as string) || null) : (e?.metaAdsToken ?? null),
    googleAdsToken: has("google_ads_token") ? ((b.google_ads_token as string) || null) : (e?.googleAdsToken ?? null),
    // Chaves Gemini — só admin pode alterar (recurso global da plataforma).
    geminiKey: admin ? secretUpdate(has("gemini_key"), b.gemini_key, e?.geminiKey ?? null) : (e?.geminiKey ?? null),
    geminiFallbackKey: admin ? secretUpdate(has("gemini_fallback_key"), b.gemini_fallback_key, e?.geminiFallbackKey ?? null) : (e?.geminiFallbackKey ?? null),
    emailProvider: has("email_provider") ? (normProvider(b.email_provider)) : (e?.emailProvider ?? null),
    emailUser: has("email_user") ? (((b.email_user as string) || "").trim() || null) : (e?.emailUser ?? null),
    // Senha: só sobrescreve quando vier um valor real (não vazio e não a máscara).
    emailPass: (has("email_pass") && isRealSecret(b.email_pass))
      ? String(b.email_pass)
      : (e?.emailPass ?? null),
    emailFrom: has("email_from") ? (((b.email_from as string) || "").trim() || null) : (e?.emailFrom ?? null),
    emailHost: has("email_host") ? (((b.email_host as string) || "").trim() || null) : (e?.emailHost ?? null),
    emailPort: has("email_port") ? (b.email_port == null || b.email_port === "" ? null : intOr(b.email_port, 587)) : (e?.emailPort ?? null),
    channelsLabel: has("channels_label")
      ? ((typeof b.channels_label === "string" && b.channels_label.trim()) ? b.channels_label.trim().slice(0, 40) : "Canais")
      : (e?.channelsLabel ?? "Canais"),
  };

  let row: typeof settingsTable.$inferSelect;

  if (!e) {
    [row] = await db.insert(settingsTable).values(updateData).returning();
  } else {
    [row] = await db.update(settingsTable).set(updateData).where(eq(settingsTable.id, e.id)).returning();
  }

  await db.insert(auditLogsTable).values({ ownerId: oid, operador: req.user?.name ?? "Sistema", evento: "SETTINGS_ATUALIZADOS", detalhes: `Configurações atualizadas` });

  // As chaves Gemini são globais da plataforma (um único deploy). Qualquer admin
  // que salvar uma chave a ativa imediatamente no runtime — sem exigir que seja
  // o dono da plataforma, o que antes fazia a chave salva nunca entrar em vigor.
  if (admin && (has("gemini_key") || has("gemini_fallback_key"))) {
    configureGeminiKeys({ primary: row.geminiKey, fallback: row.geminiFallbackKey });
  }

  res.json(mapSettings(row));
});

// Envia um e-mail de teste usando a conta configurada do portal. Salva primeiro
// (via POST /settings) e depois chama esta rota para validar a conexão SMTP.
router.post("/settings/email/test", async (req, res): Promise<void> => {
  const oid = ownerId(req);
  const to = typeof req.body?.to === "string" && req.body.to.trim()
    ? req.body.to.trim()
    : (req.user?.email ?? "");
  if (!to) {
    res.status(400).json({ error: "Informe um e-mail de destino para o teste." });
    return;
  }
  if (!(await isEmailConfiguredForOwner(oid))) {
    res.status(400).json({ error: "E-mail não configurado. Salve uma conta Gmail/Outlook antes de testar." });
    return;
  }
  try {
    await sendEmailForOwner(oid, {
      to: [to],
      subject: "Teste de e-mail — B2B App",
      text: "Este é um e-mail de teste do B2B App. Se você recebeu esta mensagem, sua integração de e-mail está funcionando. ✅",
      html: `<div style="font-family:Arial,sans-serif;color:#0f172a"><h2 style="color:#0f766e">Integração de e-mail ativa ✅</h2><p>Este é um e-mail de teste do <strong>B2B App</strong>. Se você recebeu esta mensagem, sua integração de e-mail está funcionando.</p></div>`,
    });
    res.json({ ok: true, to });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : "Falha ao enviar e-mail de teste." });
  }
});

// Partial update — only the War Room "Canais" label. Admin/gestor only.
// Kept separate from POST /settings so it never clobbers the other fields.
router.post("/settings/channels-label", async (req, res): Promise<void> => {
  const role = req.user?.role;
  if (role !== "admin" && role !== "gestor") {
    res.status(403).json({ error: "Você não tem permissão para alterar este nome." });
    return;
  }

  const raw = typeof req.body?.channels_label === "string" ? req.body.channels_label.trim() : "";
  if (!raw) {
    res.status(400).json({ error: "Informe um nome válido." });
    return;
  }
  const label = raw.slice(0, 40);
  const oid = ownerId(req);

  const e = await getOwnerSettings(oid);
  let row: typeof settingsTable.$inferSelect;
  if (!e) {
    [row] = await db.insert(settingsTable).values({ ownerId: oid, channelsLabel: label }).returning();
  } else {
    [row] = await db.update(settingsTable).set({ channelsLabel: label }).where(and(eq(settingsTable.id, e.id), eq(settingsTable.ownerId, oid))).returning();
  }

  await db.insert(auditLogsTable).values({ ownerId: oid, operador: req.user?.name ?? "?", evento: "CANAIS_RENOMEADO", detalhes: `Nome dos canais alterado para "${label}"` });
  res.json({ channels_label: row.channelsLabel });
});

// Carrega as chaves Gemini do banco para o runtime. Chamado no boot.
// Prefere a linha do dono da plataforma; se ela não tiver chave, usa a linha
// mais recente que TENHA uma chave salva (qualquer admin). Se nenhuma linha
// tiver chave, mantém a GEMINI_API_KEY do ambiente.
export async function loadGeminiKeysFromDb(): Promise<void> {
  try {
    const oid = await getPlatformOwnerId();
    if (oid != null) {
      const [own] = await db
        .select()
        .from(settingsTable)
        .where(eq(settingsTable.ownerId, oid))
        .orderBy(desc(settingsTable.id))
        .limit(1);
      if (own && (own.geminiKey || own.geminiFallbackKey)) {
        configureGeminiKeys({ primary: own.geminiKey, fallback: own.geminiFallbackKey });
        return;
      }
    }
    const [any] = await db
      .select()
      .from(settingsTable)
      .where(or(isNotNull(settingsTable.geminiKey), isNotNull(settingsTable.geminiFallbackKey)))
      .orderBy(desc(settingsTable.id))
      .limit(1);
    if (any) configureGeminiKeys({ primary: any.geminiKey, fallback: any.geminiFallbackKey });
  } catch {
    /* mantém a GEMINI_API_KEY do ambiente */
  }
}

export default router;
