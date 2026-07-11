import app from "./app";
import { isDatabaseConfigured, pool } from "@workspace/db";
import { logger } from "./lib/logger";
import { ensureSchema } from "./lib/ensure-schema";
import { seed } from "./lib/seed";
import { loadGeminiKeysFromDb } from "./routes/settings";
import { describeDbError } from "./lib/db-error";
import { resumeWppSession } from "./lib/whatsapp";

// PORT is provided by the platform (Replit workflow / Hostinger). Fall back to a
// sane default instead of crashing, so the server always boots for deploy health checks.
const rawPort = process.env["PORT"] ?? "8080";

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

if (!isDatabaseConfigured) {
  logger.warn(
    "DATABASE_URL não configurada — o servidor vai iniciar, mas login e dados só funcionarão após configurar o banco PostgreSQL.",
  );
}

app.listen(port, async (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");

  // Auto-reconnect WhatsApp Web from saved creds (independent of the DB) so
  // automated sends keep working right after a restart.
  void resumeWppSession();

  if (!isDatabaseConfigured) return;

  try {
    await pool.query("select 1");
    logger.info("Conexão com o banco de dados OK.");
  } catch (connErr) {
    const info = describeDbError(connErr);
    logger.error(
      { dbError: info.messages, code: info.code },
      `FALHA AO CONECTAR NO BANCO: ${info.messages.join(" | ")}${info.hint ? ` — DICA: ${info.hint}` : ""}`,
    );
    return;
  }

  try {
    await ensureSchema();
    await seed();
    await loadGeminiKeysFromDb();
    logger.info("Seed completo — B2B APP pronto.");
  } catch (seedErr) {
    const info = describeDbError(seedErr);
    logger.error(
      { err: seedErr, dbError: info.messages, code: info.code },
      `Erro no setup inicial do banco: ${info.messages.join(" | ")}${info.hint ? ` — DICA: ${info.hint}` : ""}`,
    );
  }
});
