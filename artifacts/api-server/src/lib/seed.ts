import { db, usersTable } from "@workspace/db";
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
  // Seed admin user (JOE — accept current and legacy emails for backward compat)
  const existing = await db.select().from(usersTable).where(
    or(
      eq(usersTable.email, "admin@joeapp.com"),
      eq(usersTable.email, "admin@b2bapp.com"),
      eq(usersTable.email, "admin@ialead.com"),
    )
  );

  if (existing.length === 0) {
    await db.insert(usersTable).values({
      name: "Administrador",
      email: "admin@joeapp.com",
      password: await seedAdminPasswordHash(),
      role: "admin",
    });
    logger.info("Usuário admin criado: admin@joeapp.com");
  } else {
    // Migrate any legacy admin email to the current one
    const current = existing.find((u) => u.email === "admin@joeapp.com");
    if (!current) {
      const legacy = existing[0];
      await db.update(usersTable)
        .set({ email: "admin@joeapp.com", name: "Administrador" })
        .where(eq(usersTable.id, legacy.id));
      logger.info(`Email admin migrado: ${legacy.email} → admin@joeapp.com`);
    }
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

  // NÃO semeamos dados de demonstração (configurações, vendedores, leads, etc.).
  // Cada portal (owner) começa vazio e recebe apenas os dados que o próprio
  // usuário cadastrar. As configurações padrão são retornadas pelo endpoint
  // GET /settings quando ainda não existe linha para o portal.
}
