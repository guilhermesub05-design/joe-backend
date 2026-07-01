import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

const { Pool } = pg;

const connectionString = process.env.DATABASE_URL;

// Intentionally do NOT throw at import time when DATABASE_URL is missing.
// The HTTP server must always boot so platform deploy/health checks pass;
// database queries will fail with a clear runtime error if it is unset.
export const isDatabaseConfigured = Boolean(connectionString);

export const pool = new Pool(connectionString ? { connectionString } : {});
export const db = drizzle(pool, { schema });

export * from "./schema";
