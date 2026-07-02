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

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token = extractToken(req);

  let session;
  try {
    session = token ? await getSession(token) : undefined;
  } catch (err) {
    req.log.error({ err }, "Falha ao validar a sessão");
    res.status(503).json({ error: "Não foi possível validar a sessão. Tente novamente." });
    return;
  }

  if (!session) {
    res.status(401).json({ error: "Não autorizado. Faça login para continuar." });
    return;
  }

  req.user = session;
  next();
}
