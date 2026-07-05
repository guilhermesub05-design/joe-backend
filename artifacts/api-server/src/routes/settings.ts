import { Router, type IRouter } from "express";
import { db, settingsTable, auditLogsTable } from "@workspace/db";
import { desc, eq } from "drizzle-orm";

const router: IRouter = Router();

const DEFAULT_SETTINGS = {
  color: "#2563eb",
  photo: null as string | null,
  pbi_url: null as string | null,
  price_standard: 199,
  price_pro: 499,
  plan: "free",
  meta_mensal: 50000,
  wpp_token: null as string | null,
  wpp_phone_id: null as string | null,
  wpp_waba_id: null as string | null,
  hubspot_token: null as string | null,
  meta_ads_token: null as string | null,
  google_ads_token: null as string | null,
  channels_label: "Canais",
  modules: { roleta: true, powerbi: true, disparo: true, automacao: true },
};

function mapSettings(s: typeof settingsTable.$inferSelect) {
  return {
    color: s.color,
    photo: s.photo,
    pbi_url: s.pbiUrl,
    price_standard: s.priceStandard,
    price_pro: s.pricePro,
    plan: s.plan,
    meta_mensal: s.metaMensal,
    wpp_token: s.wppToken,
    wpp_phone_id: s.wppPhoneId,
    wpp_waba_id: s.wppWabaId,
    hubspot_token: s.hubspotToken,
    meta_ads_token: s.metaAdsToken,
    google_ads_token: s.googleAdsToken,
    channels_label: s.channelsLabel,
    modules: {
      roleta: s.modulesRoleta,
      powerbi: s.modulesPowerbi,
      disparo: s.modulesDisparo,
      automacao: s.modulesAutomacao,
    },
  };
}

router.get("/settings", async (_req, res): Promise<void> => {
  const rows = await db.select().from(settingsTable).orderBy(desc(settingsTable.id)).limit(1);
  if (rows.length === 0) { res.json(DEFAULT_SETTINGS); return; }
  res.json(mapSettings(rows[0]));
});

router.post("/settings", async (req, res): Promise<void> => {
  if (req.user?.role !== "admin") {
    res.status(403).json({ error: "Você não tem permissão para alterar as configurações." });
    return;
  }

  const b = (req.body ?? {}) as Record<string, unknown>;
  const has = (k: string): boolean => Object.prototype.hasOwnProperty.call(b, k);

  const rows = await db.select().from(settingsTable).orderBy(desc(settingsTable.id)).limit(1);
  const e = rows[0] ?? null;

  // Partial merge: only overwrite a column when its key is present in the request
  // body. Missing keys keep the existing stored value (or the default when there
  // is no row yet). This prevents a partial save — e.g. saving the WhatsApp
  // settings without re-typing the masked HubSpot token — from wiping other
  // fields such as the HubSpot token to null.
  const modules = b.modules as { roleta?: boolean; powerbi?: boolean; disparo?: boolean; automacao?: boolean } | undefined;
  const updateData = {
    color: has("color") ? ((b.color as string) || "#2563eb") : (e?.color ?? "#2563eb"),
    photo: has("photo") ? ((b.photo as string) || null) : (e?.photo ?? null),
    pbiUrl: has("pbi_url") ? ((b.pbi_url as string) || null) : (e?.pbiUrl ?? null),
    priceStandard: has("price_standard") ? ((b.price_standard as number) ?? 199) : (e?.priceStandard ?? 199),
    pricePro: has("price_pro") ? ((b.price_pro as number) ?? 499) : (e?.pricePro ?? 499),
    plan: has("plan") ? (["free", "standard", "pro"].includes(b.plan as string) ? (b.plan as string) : (e?.plan ?? "free")) : (e?.plan ?? "free"),
    metaMensal: has("meta_mensal") ? ((b.meta_mensal as number) ?? 50000) : (e?.metaMensal ?? 50000),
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
    channelsLabel: has("channels_label")
      ? ((typeof b.channels_label === "string" && b.channels_label.trim()) ? b.channels_label.trim().slice(0, 40) : "Canais")
      : (e?.channelsLabel ?? "Canais"),
  };

  let row: typeof settingsTable.$inferSelect;

  if (rows.length === 0) {
    [row] = await db.insert(settingsTable).values(updateData).returning();
  } else {
    [row] = await db.update(settingsTable).set(updateData).where(eq(settingsTable.id, rows[0].id)).returning();
  }

  await db.insert(auditLogsTable).values({ operador: "Admin", evento: "SETTINGS_ATUALIZADOS", detalhes: `Configurações atualizadas` });
  res.json(mapSettings(row));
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

  const rows = await db.select().from(settingsTable).orderBy(desc(settingsTable.id)).limit(1);
  let row: typeof settingsTable.$inferSelect;
  if (rows.length === 0) {
    [row] = await db.insert(settingsTable).values({ channelsLabel: label }).returning();
  } else {
    [row] = await db.update(settingsTable).set({ channelsLabel: label }).where(eq(settingsTable.id, rows[0].id)).returning();
  }

  await db.insert(auditLogsTable).values({ operador: req.user?.name ?? "?", evento: "CANAIS_RENOMEADO", detalhes: `Nome dos canais alterado para "${label}"` });
  res.json({ channels_label: row.channelsLabel });
});

export default router;
