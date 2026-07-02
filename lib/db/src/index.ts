import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

const { Pool } = pg;

// Prefer DATABASE_URL, but fall back to SUPABASE_URL when it actually holds a
// Postgres connection string. Hostinger's Supabase integration injects
// SUPABASE_URL/SUPABASE_API_KEY automatically, and non-technical users often
// paste the pooler URI into SUPABASE_URL by mistake. We only accept it when it
// looks like a real pg connection string (postgres:// or postgresql://), so we
// never grab the Supabase REST URL (https://<ref>.supabase.co).
function resolveConnectionString(): string | undefined {
  const direct = process.env.DATABASE_URL?.trim();
  if (direct) return direct;
  const supa = process.env.SUPABASE_URL?.trim();
  if (supa && /^postgres(ql)?:\/\//i.test(supa)) return supa;
  return undefined;
}

const connectionString = resolveConnectionString();

// Intentionally do NOT throw at import time when the connection string is
// missing. The HTTP server must always boot so platform deploy/health checks
// pass; database queries will fail with a clear runtime error if it is unset.
export const isDatabaseConfigured = Boolean(connectionString);

function buildPoolConfig(url: string | undefined): pg.PoolConfig {
  if (!url) return {};
  try {
    const parsed = new URL(url);
    const host = parsed.hostname;
    const isLocal =
      host === "localhost" || host === "127.0.0.1" || host === "::1";
    const explicitSslMode = parsed.searchParams.has("sslmode");
    // Fail fast instead of hanging: if the DB host is unreachable, a query
    // would otherwise block until the OS TCP timeout (~2 min), which surfaces
    // to users as a generic gateway "erro de conexão". 10s gives a clear
    // ETIMEDOUT/ECONNREFUSED that we translate into a helpful hint.
    const timeouts = { connectionTimeoutMillis: 10_000 } satisfies pg.PoolConfig;
    if (isLocal || explicitSslMode) {
      // Respect whatever the connection string says (including sslmode=disable,
      // require, verify-full, no-verify) — pg handles those natively.
      return { connectionString: url, ...timeouts };
    }
    // No sslmode given for a remote host: previously pg would connect in
    // plaintext. Upgrade to TLS without CA verification instead — managed
    // Postgres poolers (Supabase, Neon, etc.) require TLS but often use CAs
    // that Node does not trust by default. For strict verification, set an
    // explicit sslmode in DATABASE_URL.
    return {
      connectionString: url,
      ssl: { rejectUnauthorized: false },
      ...timeouts,
    };
  } catch {
    return { connectionString: url };
  }
}

export const pool = new Pool(buildPoolConfig(connectionString));
export const db = drizzle(pool, { schema });

export * from "./schema";
