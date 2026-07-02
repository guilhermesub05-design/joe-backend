import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, usersTable, auditLogsTable } from "@workspace/db";
import { issueToken } from "../lib/auth";

const router: IRouter = Router();

router.post("/login", async (req, res): Promise<void> => {
  const { email, password } = req.body;

  if (!email || !password) {
    res.status(400).json({ error: "email e password são obrigatórios" });
    return;
  }

  const [user] = await db.select().from(usersTable).where(eq(usersTable.email, email));

  if (!user || user.password !== password) {
    res.status(401).json({ error: "Credenciais inválidas. Verifique e-mail e senha." });
    return;
  }

  await db.insert(auditLogsTable).values({
    operador: user.name,
    evento: "LOGIN",
    detalhes: `Acesso autenticado: ${user.email} (${user.role})`,
  });

  const token = issueToken({
    userId: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
  });

  res.json({
    success: true,
    token,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
    },
  });
});

export default router;
