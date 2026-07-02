import app from "./app";
import { isDatabaseConfigured, pool } from "@workspace/db";
import { logger } from "./lib/logger";
import { ensureSchema } from "./lib/ensure-schema";
import { seed } from "./lib/seed";

interface DbErrorInfo {
  messages: string[];
  code?: string;
  hint?: string;
}

function describeDbError(err: unknown): DbErrorInfo {
  const messages: string[] = [];
  let code: string | undefined;
  let current: unknown = err;
  let depth = 0;
  while (current instanceof Error && depth < 5) {
    messages.push(current.message);
    const maybeCode = (current as Error & { code?: unknown }).code;
    if (!code && typeof maybeCode === "string") code = maybeCode;
    current = current.cause;
    depth++;
  }
  const all = messages.join(" | ").toLowerCase();
  let hint: string | undefined;
  if (code === "28P01" || all.includes("password authentication failed")) {
    hint =
      "Senha incorreta na DATABASE_URL. Verifique a senha do banco (ou redefina em Supabase > Connect > Reset password) e atualize a variável.";
  } else if (all.includes("tenant or user not found")) {
    hint =
      "Usuário ou host errado na DATABASE_URL. O usuário deve ser postgres.<ref-do-projeto> e o host o pooler correto (ex.: aws-1-sa-east-1.pooler.supabase.com).";
  } else if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
    hint = "Host do banco não encontrado. Confira o endereço na DATABASE_URL.";
  } else if (code === "ETIMEDOUT" || code === "ECONNREFUSED") {
    hint =
      "Não foi possível alcançar o banco (porta/host bloqueado ou errado). Confira host e porta na DATABASE_URL.";
  } else if (all.includes("certificate") || all.includes("ssl")) {
    hint =
      "Problema de SSL na conexão com o banco. Adicione ?sslmode=no-verify ao final da DATABASE_URL (ou remova o sslmode atual).";
  } else if (code === "42P01" || all.includes("does not exist")) {
    hint =
      "Tabelas ausentes no banco. Reimplante o app para que o setup inicial rode novamente.";
  }
  return { messages, code, hint };
}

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
    logger.info("Seed completo — B2B APP pronto.");
  } catch (seedErr) {
    const info = describeDbError(seedErr);
    logger.error(
      { err: seedErr, dbError: info.messages, code: info.code },
      `Erro no setup inicial do banco: ${info.messages.join(" | ")}${info.hint ? ` — DICA: ${info.hint}` : ""}`,
    );
  }
});
