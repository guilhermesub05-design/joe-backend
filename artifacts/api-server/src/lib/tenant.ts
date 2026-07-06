import type { Request, Response, NextFunction } from "express";
import { eq } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      // Effective portal (tenant) the request operates on. For regular users this
      // is always their own user id. Admins may operate inside another user's
      // portal by sending the `x-portal-id` header.
      ownerId?: number;
    }
  }
}

export function isAdmin(req: Request): boolean {
  return req.user?.role === "admin";
}

// Resolve the effective owner (portal) for the request and attach it as
// req.ownerId. Must run after requireAuth.
export async function attachOwner(req: Request, res: Response, next: NextFunction): Promise<void> {
  const uid = req.user?.userId;
  if (uid === undefined) {
    res.status(401).json({ error: "Não autorizado." });
    return;
  }

  let owner = uid;

  if (isAdmin(req)) {
    const raw = req.headers["x-portal-id"];
    const val = Array.isArray(raw) ? raw[0] : raw;
    if (val && String(val) !== "" && String(val) !== String(uid)) {
      const pid = parseInt(String(val), 10);
      if (!isNaN(pid)) {
        try {
          const [u] = await db.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.id, pid));
          if (u) owner = pid;
        } catch (err) {
          req.log?.error?.({ err }, "Falha ao resolver portal");
        }
      }
    }
  }

  req.ownerId = owner;
  next();
}

// Convenience accessor guaranteed to return a number in authed routes.
export function ownerId(req: Request): number {
  return req.ownerId ?? req.user!.userId;
}
