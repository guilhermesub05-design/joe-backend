import { Router, type IRouter } from "express";
import { asc } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
import { isAdmin } from "../lib/tenant";

const router: IRouter = Router();

// GET /portals — lista de portais (usuários) que o admin pode acessar.
// Usuários não-admin recebem apenas o próprio portal.
router.get("/portals", async (req, res): Promise<void> => {
  if (!isAdmin(req)) {
    res.json([
      {
        id: req.user!.userId,
        name: req.user!.name,
        email: req.user!.email,
        role: req.user!.role,
      },
    ]);
    return;
  }

  const users = await db
    .select({ id: usersTable.id, name: usersTable.name, email: usersTable.email, role: usersTable.role })
    .from(usersTable)
    .orderBy(asc(usersTable.name));

  res.json(users);
});

export default router;
