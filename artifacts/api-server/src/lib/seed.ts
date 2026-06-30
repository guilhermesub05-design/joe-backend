import { db, usersTable, settingsTable, sellersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { logger } from "./logger";

export async function seed() {
  // Seed default admin user
  const existing = await db.select().from(usersTable).where(eq(usersTable.email, "admin@ialead.com"));

  if (existing.length === 0) {
    await db.insert(usersTable).values({
      name: "Administrador IA",
      email: "admin@ialead.com",
      password: "admin123",
      role: "admin",
    });
    logger.info("Usuário admin criado: admin@ialead.com / admin123");
  }

  // Seed default settings if not exist
  const existingSettings = await db.select().from(settingsTable).limit(1);
  if (existingSettings.length === 0) {
    await db.insert(settingsTable).values({
      color: "#0ea5e9",
      photo: null,
      pbiUrl: null,
      priceStandard: 199,
      pricePro: 499,
      modulesRoleta: true,
      modulesPowerbi: true,
      modulesDisparo: true,
      modulesAutomacao: true,
    });
    logger.info("Configurações padrão criadas.");
  }

  // Seed demo sellers if none exist
  const existingSellers = await db.select().from(sellersTable).limit(1);
  if (existingSellers.length === 0) {
    const demoSellers = [
      { name: "Rafael Torres", role: "Sales Executive", discProfile: "Dominante (D)", target: "20000", commissionRate: "6" },
      { name: "Juliana Melo", role: "Account Executive", discProfile: "Influente (I)", target: "15000", commissionRate: "5" },
      { name: "Diego Alves", role: "SDR Senior", discProfile: "Estável (S)", target: "12000", commissionRate: "4" },
    ];

    for (const s of demoSellers) {
      await db.insert(sellersTable).values({
        name: s.name,
        role: s.role,
        discProfile: s.discProfile,
        target: s.target,
        commissionRate: s.commissionRate,
        status: "online",
      });
    }
    logger.info("Vendedores demo criados.");
  }
}
