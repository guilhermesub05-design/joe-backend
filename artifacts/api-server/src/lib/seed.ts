import { randomBytes } from "node:crypto";
import { db, usersTable } from "@workspace/db";
import { eq, or } from "drizzle-orm";
import { logger } from "./logger";
import { hashPassword, isHashed } from "./password";

// ── A senha do primeiro administrador ──────────────────────────────────────
//
// Antes, sem SEED_ADMIN_PASSWORD, o admin nascia com um hash fixo guardado
// aqui — o de uma senha de fábrica, que o README-DEPLOY publicava. Guardar o hash
// em vez do texto não protegia nada: a senha era a mesma em todo banco novo e
// estava escrita no README. E administrador é a chave de TODAS as empresas
// (atravessa a licença e entra no portal de qualquer cliente).
//
// Agora não existe senha de fábrica. Com SEED_ADMIN_PASSWORD definida antes da
// primeira subida, o admin nasce com ela. Sem ela, nasce com uma senha
// aleatória que ninguém conhece — nem o log: quem opera define a senha com o
// lib/db/resetar-senha.mjs. Isto só vale para banco NOVO; um admin que já
// existe não é tocado aqui (para conferir o seu, rode lib/db/contas-admin.mjs).
async function seedAdminPasswordHash(): Promise<{ hash: string; aleatoria: boolean }> {
  const fromEnv = process.env.SEED_ADMIN_PASSWORD;
  if (fromEnv) return { hash: await hashPassword(fromEnv), aleatoria: false };
  return { hash: await hashPassword(randomBytes(32).toString("base64url")), aleatoria: true };
}

export async function seed() {
  // ── O primeiro administrador nasce só em banco NOVO ──────────────────────
  //
  // Master Admin é um só: o dono da plataforma. Esta conta de fábrica existe
  // para um banco recém-criado ter por onde entrar — e só para isso. Antes ela
  // era recriada em TODO boot em que admin@joeapp.com não existisse: excluir a
  // conta de fábrica para ficar como único Master Admin durava até o próximo
  // deploy, quando ela voltava sozinha (e, com SEED_ADMIN_PASSWORD definida,
  // voltava com uma senha conhecida).
  const [algumAdmin] = await db
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(eq(usersTable.role, "admin"))
    .limit(1);

  // Seed admin user (JOE — accept current and legacy emails for backward compat)
  const existing = algumAdmin ? [] : await db.select().from(usersTable).where(
    or(
      eq(usersTable.email, "admin@joeapp.com"),
      eq(usersTable.email, "admin@b2bapp.com"),
      eq(usersTable.email, "admin@ialead.com"),
    )
  );

  if (algumAdmin) {
    // Já existe um Master Admin: não cria, não renomeia, não toca em nada.
  } else if (existing.length === 0) {
    const senha = await seedAdminPasswordHash();
    await db.insert(usersTable).values({
      name: "Administrador",
      email: "admin@joeapp.com",
      password: senha.hash,
      role: "admin",
    });
    if (senha.aleatoria) {
      logger.warn(
        "Usuário admin criado (admin@joeapp.com) com senha aleatória — ninguém a conhece. " +
        "Defina a sua com lib/db/resetar-senha.mjs, ou defina SEED_ADMIN_PASSWORD antes da primeira subida.",
      );
    } else {
      logger.info("Usuário admin criado: admin@joeapp.com (senha de SEED_ADMIN_PASSWORD)");
    }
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
