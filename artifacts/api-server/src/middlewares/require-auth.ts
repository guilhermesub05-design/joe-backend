import type { Request, Response, NextFunction } from "express";
import { getSession, type AuthSession } from "../lib/auth";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthSession;
    }
  }
}

function extractToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (header && header.startsWith("Bearer ")) {
    return header.slice(7).trim();
  }
  return null;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractToken(req);
  const session = token ? getSession(token) : undefined;

  if (!session) {
    res.status(401).json({ error: "Não autorizado. Faça login para continuar." });
    return;
  }

  req.user = session;
  next();
}
