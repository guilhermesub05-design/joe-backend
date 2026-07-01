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

// Resolves the requesting user from the `x-user-email` header and attaches it to
// the request. Consistent with the project's simple MVP auth (no JWT/session):
// the role is read from the DB, not trusted from the client.
export async function resolveUser(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const email = String(req.header("x-user-email") ?? "").trim().toLowerCase();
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
