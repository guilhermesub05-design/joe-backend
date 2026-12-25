import type { Request, Response, NextFunction } from "express";
import { getSession, type AuthSession } from "../lib/auth";
import { verifyMediaToken } from "../lib/media-token";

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

// Inline media (<img>/<video>) can't send an Authorization header, so the media
// route accepts a short-lived, HMAC-signed media token via `?mtoken=` instead.
// This token only grants media access for one owner and expires quickly — the
// primary session token is NEVER placed in a URL.
function tryMediaToken(req: Request): AuthSession | null {
  if (!req.path.endsWith("/whatsapp/media")) return null;
  const raw = req.query?.mtoken;
  const mtoken = typeof raw === "string" ? raw.trim() : "";
  if (!mtoken) return null;
  const oid = verifyMediaToken(mtoken);
  if (oid === null) return null;
  // Minimal session scoped to the owner. attachOwner will set req.ownerId = oid
  // (non-admin path), which is exactly what the media route needs.
  return { userId: oid, name: "media", email: "", role: "media" };
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const mediaSession = tryMediaToken(req);
  if (mediaSession) {
    req.user = mediaSession;
    next();
    return;
  }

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
