import { db, usersTable, settingsTable, sellersTable } from "@workspace/db";
import { eq, or } from "drizzle-orm";
import { logger } from "./logger";
import { hashPassword, isHashed } from "./password";

// Default admin password hash (bcrypt of the shipped demo password). Kept as a
// hash — not plaintext — so no credential literal lives in source. Override with
// the SEED_ADMIN_PASSWORD env var to seed a different admin password.
const DEFAULT_ADMIN_PASSWORD_HASH =
  "$2b$10$L9RMnkephtGUfCs4QzGuJOlD9982.m/dugvjrRFSekTLWA8VfofpC";

async function seedAdminPasswordHash(): Promise<string> {
  const fromEnv = process.env.SEED_ADMIN_PASSWORD;
  return fromEnv ? hashPassword(fromEnv) : DEFAULT_ADMIN_PASSWORD_HASH;
}

export async function seed() {
  // Seed admin user (B2B APP — accept both new and old email for backward compat)
  const existing = await db.select().from(usersTable).where(
    or(eq(usersTable.email, "admin@b2bapp.com"), eq(usersTable.email, "admin@ialead.com"))
  );

  if (existing.length === 0) {
    await db.insert(usersTable).values({
      name: "Administrador",
      email: "admin@b2bapp.com",
      password: await seedAdminPasswordHash(),
      role: "admin",
    });
    logger.info("Usuário admin criado: admin@b2bapp.com");
  } else if (existing[0].email === "admin@ialead.com") {
    // Migrate old email to new one
    await db.update(usersTable)
      .set({ email: "admin@b2bapp.com", name: "Administrador" })
      .where(eq(usersTable.email, "admin@ialead.com"));
    logger.info("Email admin migrado: admin@ialead.com → admin@b2bapp.com");
  }

  // Migrate any legacy plaintext passwords to bcrypt hashes so no plaintext
  // credential remains stored (databases created before password hashing).
  const allUsers = await db.select().from(usersTable);
  for (const u of allUsers) {
    if (!isHashed(u.password)) {
      await db
        .update(usersTable)
        .set({ password: await hashPassword(u.password) })
        .where(eq(usersTable.id, u.id));
      logger.info(`Senha migrada para hash: ${u.email}`);
    }
  }

  // Seed default settings if not exist
  const existingSettings = await db.select().from(settingsTable).limit(1);
  if (existingSettings.length === 0) {
    await db.insert(settingsTable).values({
      color: "#2563eb",
      photo: null,
      pbiUrl: null,
      priceStandard: 199,
      pricePro: 499,
      modulesRoleta: true,
      modulesPowerbi: true,
      modulesDisparo: true,
      modulesAutomacao: true,
      metaMensal: 50000,
    });
    logger.info("Configurações padrão B2B APP criadas.");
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
      await db.insert(sellersTable).values({ name: s.name, role: s.role, discProfile: s.discProfile, target: s.target, commissionRate: s.commissionRate, status: "online" });
    }
    logger.info("Vendedores demo criados.");
  }
}
