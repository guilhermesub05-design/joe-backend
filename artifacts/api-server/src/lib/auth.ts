import { randomBytes } from "crypto";
import { eq, lt } from "drizzle-orm";
import { db, sessionsTable } from "@workspace/db";

export interface AuthSession {
  userId: number;
  name: string;
  email: string;
  role: string;
}

// Sessions live for 30 days. Persisted in Postgres so they survive server
// restarts and page refreshes without forcing a re-login.
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export async function issueToken(session: AuthSession): Promise<string> {
  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await db.insert(sessionsTable).values({
    token,
    userId: session.userId,
    name: session.name,
    email: session.email,
    role: session.role,
    expiresAt,
  });
  return token;
}

export async function getSession(token: string): Promise<AuthSession | undefined> {
  const [row] = await db.select().from(sessionsTable).where(eq(sessionsTable.token, token));
  if (!row) return undefined;

  if (row.expiresAt.getTime() <= Date.now()) {
    // Expired: clean up and treat as invalid.
    await db.delete(sessionsTable).where(eq(sessionsTable.token, token));
    return undefined;
  }

  return {
    userId: row.userId,
    name: row.name,
    email: row.email,
    role: row.role,
  };
}

export async function revokeToken(token: string): Promise<void> {
  await db.delete(sessionsTable).where(eq(sessionsTable.token, token));
}

export async function purgeExpiredSessions(): Promise<void> {
  await db.delete(sessionsTable).where(lt(sessionsTable.expiresAt, new Date()));
}
