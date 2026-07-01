import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, usersTable, auditLogsTable } from "@workspace/db";
import { resolveUser, requireRole } from "../lib/require-role";

const router: IRouter = Router();

const ROLES = ["admin", "gestor", "vendedor"] as const;
type Role = (typeof ROLES)[number];

function publicUser(u: typeof usersTable.$inferSelect) {
  return { id: u.id, name: u.name, email: u.email, role: u.role, createdAt: u.createdAt };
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

  const [created] = await db.insert(usersTable).values({ name, email, password, role }).returning();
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
  if (req.body?.password) patch.password = String(req.body.password);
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

router.delete("/users/:id", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "ID inválido." });
    return;
  }
  if (req.authUser!.id === id) {
    res.status(400).json({ error: "Você não pode excluir a si mesmo." });
    return;
  }
  const [target] = await db.select().from(usersTable).where(eq(usersTable.id, id));
  if (!target) {
    res.status(404).json({ error: "Usuário não encontrado." });
    return;
  }
  if (target.role === "admin") {
    const admins = await db.select().from(usersTable).where(eq(usersTable.role, "admin"));
    if (admins.length <= 1) {
      res.status(400).json({ error: "Não é possível excluir o único administrador." });
      return;
    }
  }
  await db.delete(usersTable).where(eq(usersTable.id, id));
  await db.insert(auditLogsTable).values({
    operador: req.authUser!.name,
    evento: "USER_DELETE",
    detalhes: `Usuário excluído: ${target.email}`,
  });
  res.json({ success: true });
});

export default router;
