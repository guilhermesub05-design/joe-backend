import { randomBytes } from "crypto";

export interface AuthSession {
  userId: number;
  name: string;
  email: string;
  role: string;
}

const sessions = new Map<string, AuthSession>();

export function issueToken(session: AuthSession): string {
  const token = randomBytes(32).toString("hex");
  sessions.set(token, session);
  return token;
}

export function getSession(token: string): AuthSession | undefined {
  return sessions.get(token);
}

export function revokeToken(token: string): void {
  sessions.delete(token);
}
