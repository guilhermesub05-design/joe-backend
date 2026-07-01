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
  meta_mensal: 50000,
  wpp_token: null as string | null,
  wpp_phone_id: null as string | null,
  wpp_waba_id: null as string | null,
  hubspot_token: null as string | null,
  modules: { roleta: true, powerbi: true, disparo: true, automacao: true },
};

function mapSettings(s: typeof settingsTable.$inferSelect) {
  return {
    color: s.color,
    photo: s.photo,
    pbi_url: s.pbiUrl,
    price_standard: s.priceStandard,
    price_pro: s.pricePro,
    meta_mensal: s.metaMensal,
    wpp_token: s.wppToken,
    wpp_phone_id: s.wppPhoneId,
    wpp_waba_id: s.wppWabaId,
    hubspot_token: s.hubspotToken,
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
  const { color, photo, pbi_url, price_standard, price_pro, meta_mensal, modules, wpp_token, wpp_phone_id, wpp_waba_id, hubspot_token } = req.body;

  const rows = await db.select().from(settingsTable).limit(1);

  const updateData = {
    color: (color as string) ?? "#2563eb",
    photo: (photo as string) || null,
    pbiUrl: (pbi_url as string) || null,
    priceStandard: (price_standard as number) ?? 199,
    pricePro: (price_pro as number) ?? 499,
    metaMensal: (meta_mensal as number) ?? 50000,
    modulesRoleta: (modules as { roleta?: boolean })?.roleta ?? true,
    modulesPowerbi: (modules as { powerbi?: boolean })?.powerbi ?? true,
    modulesDisparo: (modules as { disparo?: boolean })?.disparo ?? true,
    modulesAutomacao: (modules as { automacao?: boolean })?.automacao ?? true,
    wppToken: wpp_token !== undefined ? ((wpp_token as string) || null) : null,
    wppPhoneId: wpp_phone_id !== undefined ? ((wpp_phone_id as string) || null) : null,
    wppWabaId: wpp_waba_id !== undefined ? ((wpp_waba_id as string) || null) : null,
    hubspotToken: hubspot_token !== undefined ? ((hubspot_token as string) || null) : null,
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

export default router;
