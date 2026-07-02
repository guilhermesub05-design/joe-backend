import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, usersTable, auditLogsTable, isDatabaseConfigured } from "@workspace/db";
import { issueToken, revokeToken } from "../lib/auth";
import { requireAuth } from "../middlewares/require-auth";
import { dbErrorMessage } from "../lib/db-error";
import { verifyPassword, hashPassword, isHashed } from "../lib/password";

const router: IRouter = Router();

router.post("/login", async (req, res): Promise<void> => {
  const { email, password } = req.body ?? {};

  if (!email || !password) {
    res.status(400).json({ error: "email e password são obrigatórios" });
    return;
  }

  if (!isDatabaseConfigured) {
    res.status(503).json({
      error:
        "Banco de dados não configurado. Defina a variável DATABASE_URL no painel da hospedagem e reinicie o app.",
    });
    return;
  }

  let user;
  try {
    [user] = await db.select().from(usersTable).where(eq(usersTable.email, email));
  } catch (err) {
    // Sem este try/catch, uma falha de conexão viraria um 500 sem JSON e o
    // frontend mostraria apenas "Erro de conexão" sem explicar a causa.
    req.log.error({ err }, "Falha ao consultar o banco no login");
    res.status(503).json({
      error: `Não foi possível conectar ao banco de dados. ${dbErrorMessage(err)}`,
    });
    return;
  }

  if (!user || !(await verifyPassword(password, user.password))) {
    res.status(401).json({ error: "Credenciais inválidas. Verifique e-mail e senha." });
    return;
  }

  // Upgrade legacy plaintext passwords to a hash on first successful login so
  // no plaintext lingers in the database after users authenticate.
  if (!isHashed(user.password)) {
    try {
      await db
        .update(usersTable)
        .set({ password: await hashPassword(password) })
        .where(eq(usersTable.id, user.id));
    } catch (err) {
      req.log.error({ err }, "Falha ao migrar a senha para hash no login");
    }
  }

  try {
    await db.insert(auditLogsTable).values({
      operador: user.name,
      evento: "LOGIN",
      detalhes: `Acesso autenticado: ${user.email} (${user.role})`,
    });
  } catch (err) {
    // Log de auditoria não deve impedir o login — apenas registra a falha.
    req.log.error({ err }, "Falha ao gravar log de auditoria no login");
  }

  let token: string;
  try {
    token = await issueToken({
      userId: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
    });
  } catch (err) {
    req.log.error({ err }, "Falha ao criar a sessão no login");
    res.status(503).json({
      error: `Não foi possível criar a sessão. ${dbErrorMessage(err)}`,
    });
    return;
  }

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

// Revalida o token existente após um refresh de página. requireAuth já valida
// e limpa sessões expiradas; aqui apenas devolvemos o usuário da sessão.
router.get("/me", requireAuth, (req, res): void => {
  const user = req.user!;
  res.json({
    user: {
      id: user.userId,
      name: user.name,
      email: user.email,
      role: user.role,
    },
  });
});

// Invalida a sessão no servidor para que o token não possa ser reutilizado.
router.post("/logout", requireAuth, async (req, res): Promise<void> => {
  const header = req.headers.authorization;
  const token = header && header.startsWith("Bearer ") ? header.slice(7).trim() : null;
  if (token) {
    try {
      await revokeToken(token);
    } catch (err) {
      req.log.error({ err }, "Falha ao revogar a sessão no logout");
    }
  }
  res.json({ success: true });
});

export default router;
