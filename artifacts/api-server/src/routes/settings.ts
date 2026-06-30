import { Router, type IRouter } from "express";
import { db, settingsTable, auditLogsTable } from "@workspace/db";
import { desc } from "drizzle-orm";

const router: IRouter = Router();

const DEFAULT_SETTINGS = {
  color: "#0ea5e9",
  photo: null,
  pbi_url: null,
  price_standard: 199,
  price_pro: 499,
  modules: {
    roleta: true,
    powerbi: true,
    disparo: true,
    automacao: true,
  },
};

function mapSettings(s: typeof settingsTable.$inferSelect) {
  return {
    color: s.color,
    photo: s.photo,
    pbi_url: s.pbiUrl,
    price_standard: s.priceStandard,
    price_pro: s.pricePro,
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

  if (rows.length === 0) {
    res.json(DEFAULT_SETTINGS);
    return;
  }

  res.json(mapSettings(rows[0]));
});

router.post("/settings", async (req, res): Promise<void> => {
  const { color, photo, pbi_url, price_standard, price_pro, modules } = req.body;

  const rows = await db.select().from(settingsTable).limit(1);

  const updateData = {
    color: color ?? "#0ea5e9",
    photo: photo || null,
    pbiUrl: pbi_url || null,
    priceStandard: price_standard ?? 199,
    pricePro: price_pro ?? 499,
    modulesRoleta: modules?.roleta ?? true,
    modulesPowerbi: modules?.powerbi ?? true,
    modulesDisparo: modules?.disparo ?? true,
    modulesAutomacao: modules?.automacao ?? true,
  };

  let row: typeof settingsTable.$inferSelect;

  if (rows.length === 0) {
    [row] = await db.insert(settingsTable).values(updateData).returning();
  } else {
    const { eq } = await import("drizzle-orm");
    [row] = await db.update(settingsTable).set(updateData).where(eq(settingsTable.id, rows[0].id)).returning();
  }

  await db.insert(auditLogsTable).values({
    operador: "Admin",
    evento: "SETTINGS_ATUALIZADOS",
    detalhes: `Configurações do sistema atualizadas (cor: ${color})`,
  });

  res.json(mapSettings(row));
});

export default router;
