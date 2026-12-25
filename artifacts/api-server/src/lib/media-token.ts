import { createHmac, timingSafeEqual, randomBytes } from "crypto";

// Short-lived, HMAC-signed tokens used ONLY to authorize inline WhatsApp media
// (<img>/<video> tags) that cannot send an Authorization header. We never put
// the primary session token in a URL — it would leak into logs, browser history
// and referrers. Instead we mint a scoped token that only grants media access
// for a single owner (portal) and expires quickly.

const TTL_MS = 30 * 60 * 1000; // 30 minutes

// Prefer SESSION_SECRET; if it is missing, fall back to a per-process RANDOM
// secret (never a hardcoded constant) so tokens can never be forged. A random
// fallback simply means tokens don't survive a restart — harmless given the
// short TTL and the frontend re-fetching on demand. We do NOT throw at import
// (boot resilience: the HTTP server must still listen for health checks).
const RUNTIME_SECRET = randomBytes(32).toString("hex");

function secret(): string {
  return process.env.SESSION_SECRET || RUNTIME_SECRET;
}

function sign(payload: string): string {
  return createHmac("sha256", secret()).update(payload).digest("hex");
}

export function signMediaToken(ownerId: number): string {
  const exp = Date.now() + TTL_MS;
  const payload = `${ownerId}.${exp}`;
  return `${payload}.${sign(payload)}`;
}

// Returns the ownerId if the token is valid and unexpired, otherwise null.
export function verifyMediaToken(token: string): number | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [oidStr, expStr, mac] = parts;
  const payload = `${oidStr}.${expStr}`;
  const expected = sign(payload);
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp <= Date.now()) return null;
  const oid = Number(oidStr);
  if (!Number.isInteger(oid) || oid <= 0) return null;
  return oid;
}

export const MEDIA_TOKEN_TTL_MS = TTL_MS;
