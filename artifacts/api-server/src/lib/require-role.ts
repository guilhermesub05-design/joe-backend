import type { Request, Response, NextFunction } from "express";
import { eq } from "drizzle-orm";
import { db, usersTable, type User } from "@workspace/db";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      authUser?: User;
    }
  }
}

// Resolves the requesting user from the AUTHENTICATED session (req.user, set by
// requireAuth) and attaches the full DB row to the request. The role is always
// re-read from the DB. The legacy `x-user-email` header is intentionally
// ignored: it is client-supplied and was spoofable (privilege escalation).
export async function resolveUser(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const email = String(req.user?.email ?? "").trim().toLowerCase();
  if (email) {
    const [user] = await db.select().from(usersTable).where(eq(usersTable.email, email));
    if (user) req.authUser = user;
  }
  next();
}

// Guards a route so only the listed roles may access it.
export function requireRole(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({ error: "Não autenticado. Faça login novamente." });
      return;
    }
    if (!roles.includes(req.authUser.role)) {
      res.status(403).json({ error: "Você não tem permissão para esta ação." });
      return;
    }
    next();
  };
}
