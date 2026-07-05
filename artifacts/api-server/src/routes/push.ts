import { Router, type IRouter } from "express";
import { db, pushTokensTable } from "@workspace/db";
import { sql } from "drizzle-orm";

const router: IRouter = Router();

// Registra (ou atualiza) o token de push do dispositivo. Usado pelo app de
// celular (Expo) para permitir o envio de notificações no futuro.
router.post("/push/register", async (req, res) => {
  const body = (req.body ?? {}) as { token?: unknown; platform?: unknown };
  const token = typeof body.token === "string" ? body.token.trim() : "";
  if (!token) {
    res.status(400).json({ error: "token é obrigatório" });
    return;
  }
  const platform =
    typeof body.platform === "string" && body.platform.trim()
      ? body.platform.trim()
      : "unknown";
  try {
    await db
      .insert(pushTokensTable)
      .values({ token, platform })
      .onConflictDoUpdate({
        target: pushTokensTable.token,
        set: { platform, updatedAt: sql`now()` },
      });
    res.json({ success: true, message: "Token de notificação registrado." });
  } catch (err) {
    req.log.error({ err }, "Falha ao registrar push token");
    res.status(500).json({ error: "Falha ao registrar token de notificação." });
  }
});

export default router;
