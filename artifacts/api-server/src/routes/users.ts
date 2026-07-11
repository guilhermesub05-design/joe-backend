import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, usersTable, auditLogsTable, sessionsTable } from "@workspace/db";
import { resolveUser, requireRole } from "../lib/require-role";
import { hashPassword, generateTempPassword } from "../lib/password";

const router: IRouter = Router();

const ROLES = ["admin", "gestor", "vendedor"] as const;
type Role = (typeof ROLES)[number];

const ROLE_LABELS: Record<Role, string> = {
  admin: "Administrador",
  gestor: "Gestor",
  vendedor: "Vendedor",
};

function publicUser(u: typeof usersTable.$inferSelect) {
  return { id: u.id, name: u.name, email: u.email, phone: u.phone, photoUrl: u.photoUrl, role: u.role, createdAt: u.createdAt };
}

function credentialsMessage(
  u: typeof usersTable.$inferSelect,
  appUrl: string,
  password: string,
): string {
  const roleLabel = ROLE_LABELS[(u.role as Role)] ?? u.role;
  return [
    `🔐 *B2B APP — Seus acessos*`,
    ``,
    `Olá, ${u.name}! Seu acesso à plataforma foi liberado.`,
    ``,
    `🌐 Endereço: ${appUrl}`,
    `👤 Login: ${u.email}`,
    `🔑 Senha: ${password}`,
    `🎫 Perfil: ${roleLabel}`,
    ``,
    `Recomendamos alterar a senha após o primeiro acesso.`,
  ].join("\n");
}

// All user-management endpoints require an authenticated admin.
router.use("/users", resolveUser, requireRole("admin"));

router.get("/users", async (_req, res): Promise<void> => {
  const rows = await db.select().from(usersTable).orderBy(usersTable.id);
  res.json({ users: rows.map(publicUser) });
});

router.post("/users", async (req, res): Promise<void> => {
  const name = String(req.body?.name ?? "").trim();
  const email = String(req.body?.email ?? "").trim().toLowerCase();
  const password = String(req.body?.password ?? "");
  const phone = String(req.body?.phone ?? "").trim() || null;
  const role = String(req.body?.role ?? "vendedor") as Role;

  if (!name || !email || !password) {
    res.status(400).json({ error: "Nome, e-mail e senha são obrigatórios." });
    return;
  }
  if (!ROLES.includes(role)) {
    res.status(400).json({ error: "Perfil de acesso inválido." });
    return;
  }
  const [dup] = await db.select().from(usersTable).where(eq(usersTable.email, email));
  if (dup) {
    res.status(409).json({ error: "Já existe um usuário com este e-mail." });
    return;
  }

  const [created] = await db
    .insert(usersTable)
    .values({ name, email, password: await hashPassword(password), phone, role })
    .returning();
  await db.insert(auditLogsTable).values({
    operador: req.authUser!.name,
    evento: "USER_CREATE",
    detalhes: `Usuário criado: ${email} (${role})`,
  });
  res.status(201).json({ user: publicUser(created) });
});

router.put("/users/:id", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "ID inválido." });
    return;
  }
  const [target] = await db.select().from(usersTable).where(eq(usersTable.id, id));
  if (!target) {
    res.status(404).json({ error: "Usuário não encontrado." });
    return;
  }

  const patch: Partial<typeof usersTable.$inferInsert> = {};
  if (req.body?.name != null) patch.name = String(req.body.name).trim();
  if (req.body?.email != null) {
    const email = String(req.body.email).trim().toLowerCase();
    const [dup] = await db.select().from(usersTable).where(eq(usersTable.email, email));
    if (dup && dup.id !== id) {
      res.status(409).json({ error: "Já existe um usuário com este e-mail." });
      return;
    }
    patch.email = email;
  }
  if (req.body?.password) patch.password = await hashPassword(String(req.body.password));
  if (req.body?.phone !== undefined) patch.phone = String(req.body.phone ?? "").trim() || null;
  if (req.body?.role != null) {
    const role = String(req.body.role) as Role;
    if (!ROLES.includes(role)) {
      res.status(400).json({ error: "Perfil de acesso inválido." });
      return;
    }
    // Prevent demoting the last admin.
    if (target.role === "admin" && role !== "admin") {
      const admins = await db.select().from(usersTable).where(eq(usersTable.role, "admin"));
      if (admins.length <= 1) {
        res.status(400).json({ error: "Não é possível rebaixar o único administrador." });
        return;
      }
    }
    patch.role = role;
  }

  const [updated] = await db.update(usersTable).set(patch).where(eq(usersTable.id, id)).returning();
  await db.insert(auditLogsTable).values({
    operador: req.authUser!.name,
    evento: "USER_UPDATE",
    detalhes: `Usuário atualizado: ${updated.email} (${updated.role})`,
  });
  res.json({ user: publicUser(updated) });
});

// Build the credential message for a user so the admin can deliver it via
// WhatsApp / e-mail. Passwords are stored hashed and cannot be read back, so we
// generate a fresh temporary password, persist its hash, and return the
// plaintext once in the delivered message. The user is asked to change it after
// first login.
router.get("/users/:id/credentials", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "ID inválido." });
    return;
  }
  const [target] = await db.select().from(usersTable).where(eq(usersTable.id, id));
  if (!target) {
    res.status(404).json({ error: "Usuário não encontrado." });
    return;
  }

  const tempPassword = generateTempPassword();
  await db
    .update(usersTable)
    .set({ password: await hashPassword(tempPassword) })
    .where(eq(usersTable.id, id));
  await db.insert(auditLogsTable).values({
    operador: req.authUser!.name,
    evento: "USER_CREDENTIALS",
    detalhes: `Senha temporária gerada para envio de acesso: ${target.email}`,
  });

  const hostUrl = `${req.protocol}://${req.get("host") ?? ""}`;
  const appUrl = String(req.query.appUrl ?? "").trim() || hostUrl;
  res.json({
    name: target.name,
    email: target.email,
    phone: target.phone,
    subject: "B2B APP — Seus acessos",
    message: credentialsMessage(target, appUrl, tempPassword),
  });
});

router.delete("/users/:id", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "ID inválido." });
    return;
  }
  const [target] = await db.select().from(usersTable).where(eq(usersTable.id, id));
  if (!target) {
    res.status(404).json({ error: "Usuário não encontrado." });
    return;
  }
  // Única proteção: nunca deixar o sistema sem administrador. Excluir a
  // própria conta é permitido desde que exista outro admin.
  if (target.role === "admin") {
    const admins = await db.select().from(usersTable).where(eq(usersTable.role, "admin"));
    if (admins.length <= 1) {
      res.status(400).json({ error: "Não é possível excluir o único administrador." });
      return;
    }
  }
  const isSelf = req.authUser!.id === id;
  await db.delete(usersTable).where(eq(usersTable.id, id));
  // Revoga imediatamente todas as sessões do usuário excluído.
  await db.delete(sessionsTable).where(eq(sessionsTable.userId, id));
  await db.insert(auditLogsTable).values({
    operador: req.authUser!.name,
    evento: "USER_DELETE",
    detalhes: isSelf
      ? `Usuário excluiu a própria conta: ${target.email}`
      : `Usuário excluído: ${target.email}`,
  });
  res.json({ success: true, self: isSelf });
});

export default router;
