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
      company: user.company,
      photoUrl: user.photoUrl,
    },
  });
});

// Cadastro público: qualquer pessoa cria a própria conta e entra como "vendedor".
// O admin ajusta o nível de acesso depois na tela de Usuários.
router.post("/signup", async (req, res): Promise<void> => {
  const name = String(req.body?.name ?? "").trim();
  const email = String(req.body?.email ?? "").trim().toLowerCase();
  const password = String(req.body?.password ?? "");
  const company = String(req.body?.company ?? "").trim();

  if (!name || !email || !password) {
    res.status(400).json({ error: "Nome, e-mail e senha são obrigatórios." });
    return;
  }
  if (!company) {
    res.status(400).json({ error: "Informe o nome da empresa." });
    return;
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    res.status(400).json({ error: "Informe um e-mail válido." });
    return;
  }
  if (password.length < 6) {
    res.status(400).json({ error: "A senha deve ter pelo menos 6 caracteres." });
    return;
  }
  if (!isDatabaseConfigured) {
    res.status(503).json({ error: "Banco de dados não configurado. Tente novamente mais tarde." });
    return;
  }

  let dup;
  try {
    [dup] = await db.select().from(usersTable).where(eq(usersTable.email, email));
  } catch (err) {
    req.log.error({ err }, "Falha ao verificar e-mail no cadastro");
    res.status(503).json({ error: `Não foi possível concluir o cadastro. ${dbErrorMessage(err)}` });
    return;
  }
  if (dup) {
    res.status(409).json({ error: "Já existe uma conta com este e-mail. Faça login." });
    return;
  }

  let created;
  try {
    [created] = await db
      .insert(usersTable)
      .values({ name, email, company, password: await hashPassword(password), role: "vendedor" })
      .returning();
  } catch (err) {
    req.log.error({ err }, "Falha ao criar a conta no cadastro");
    res.status(503).json({ error: `Não foi possível criar a conta. ${dbErrorMessage(err)}` });
    return;
  }

  try {
    await db.insert(auditLogsTable).values({
      operador: created.name,
      evento: "USER_SIGNUP",
      detalhes: `Autocadastro: ${created.email} (${created.role})`,
    });
  } catch (err) {
    req.log.error({ err }, "Falha ao gravar auditoria do cadastro");
  }

  let token: string;
  try {
    token = await issueToken({
      userId: created.id,
      name: created.name,
      email: created.email,
      role: created.role,
    });
  } catch (err) {
    req.log.error({ err }, "Falha ao criar a sessão no cadastro");
    res.status(503).json({
      error: `Conta criada, mas não foi possível iniciar a sessão. Faça login. ${dbErrorMessage(err)}`,
    });
    return;
  }

  res.status(201).json({
    success: true,
    token,
    user: {
      id: created.id,
      name: created.name,
      email: created.email,
      role: created.role,
      company: created.company,
      photoUrl: created.photoUrl,
    },
  });
});

// Revalida o token existente após um refresh de página e devolve os dados
// atuais do usuário (papel e foto lidos do banco, para refletir mudanças que o
// admin tenha feito no nível de acesso).
router.get("/me", requireAuth, async (req, res): Promise<void> => {
  const sess = req.user!;
  try {
    const [u] = await db.select().from(usersTable).where(eq(usersTable.id, sess.userId));
    if (!u) {
      res.status(401).json({ error: "Conta não encontrada. Faça login novamente." });
      return;
    }
    res.json({
      user: { id: u.id, name: u.name, email: u.email, role: u.role, company: u.company, photoUrl: u.photoUrl },
    });
  } catch (err) {
    req.log.error({ err }, "Falha ao carregar o usuário em /me");
    res.status(503).json({ error: "Não foi possível carregar seus dados. Tente novamente." });
  }
});

// Cada usuário atualiza a própria foto de perfil. A imagem chega como data URL
// (base64) e é guardada no banco, sobrevivendo a republicações na Hostinger.
router.put("/me/photo", requireAuth, async (req, res): Promise<void> => {
  const sess = req.user!;
  const photo = req.body?.photo;

  if (photo !== null && photo !== undefined && typeof photo !== "string") {
    res.status(400).json({ error: "Formato de foto inválido." });
    return;
  }
  const value = typeof photo === "string" && photo.length > 0 ? photo : null;
  if (value !== null) {
    if (!value.startsWith("data:image/")) {
      res.status(400).json({ error: "Envie um arquivo de imagem válido." });
      return;
    }
    if (value.length > 1_500_000) {
      res.status(400).json({ error: "Imagem muito grande. Escolha uma foto menor." });
      return;
    }
  }

  try {
    const [u] = await db
      .update(usersTable)
      .set({ photoUrl: value })
      .where(eq(usersTable.id, sess.userId))
      .returning();
    if (!u) {
      res.status(404).json({ error: "Usuário não encontrado." });
      return;
    }
    res.json({ user: { id: u.id, name: u.name, email: u.email, role: u.role, photoUrl: u.photoUrl } });
  } catch (err) {
    req.log.error({ err }, "Falha ao salvar a foto de perfil");
    res.status(503).json({ error: `Não foi possível salvar a foto. ${dbErrorMessage(err)}` });
  }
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
