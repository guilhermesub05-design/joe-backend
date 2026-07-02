import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

const { Pool } = pg;

const connectionString = process.env.DATABASE_URL;

// Intentionally do NOT throw at import time when DATABASE_URL is missing.
// The HTTP server must always boot so platform deploy/health checks pass;
// database queries will fail with a clear runtime error if it is unset.
export const isDatabaseConfigured = Boolean(connectionString);

function buildPoolConfig(url: string | undefined): pg.PoolConfig {
  if (!url) return {};
  try {
    const parsed = new URL(url);
    const host = parsed.hostname;
    const isLocal =
      host === "localhost" || host === "127.0.0.1" || host === "::1";
    const explicitSslMode = parsed.searchParams.has("sslmode");
    if (isLocal || explicitSslMode) {
      // Respect whatever the connection string says (including sslmode=disable,
      // require, verify-full, no-verify) — pg handles those natively.
      return { connectionString: url };
    }
    // No sslmode given for a remote host: previously pg would connect in
    // plaintext. Upgrade to TLS without CA verification instead — managed
    // Postgres poolers (Supabase, Neon, etc.) require TLS but often use CAs
    // that Node does not trust by default. For strict verification, set an
    // explicit sslmode in DATABASE_URL.
    return { connectionString: url, ssl: { rejectUnauthorized: false } };
  } catch {
    return { connectionString: url };
  }
}

export const pool = new Pool(buildPoolConfig(connectionString));
export const db = drizzle(pool, { schema });

export * from "./schema";
