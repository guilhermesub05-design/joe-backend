import app from "./app";
import { isDatabaseConfigured } from "@workspace/db";
import { logger } from "./lib/logger";
import { ensureSchema } from "./lib/ensure-schema";
import { seed } from "./lib/seed";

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

  if (!isDatabaseConfigured) return;

  try {
    await ensureSchema();
    await seed();
    logger.info("Seed completo — B2B APP pronto.");
  } catch (seedErr) {
    logger.error({ err: seedErr }, "Erro no setup inicial do banco");
  }
});
