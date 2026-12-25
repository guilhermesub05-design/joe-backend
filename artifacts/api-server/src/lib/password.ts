import bcrypt from "bcryptjs";
import { randomInt } from "node:crypto";

const SALT_ROUNDS = 10;

// Bcrypt hashes always start with the algorithm identifier ($2a$/$2b$/$2y$).
// We use this to distinguish already-hashed values from legacy plaintext ones.
const BCRYPT_PREFIX = /^\$2[aby]\$/;

export function isHashed(value: string): boolean {
  return BCRYPT_PREFIX.test(value);
}

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, SALT_ROUNDS);
}

// Compares a plaintext password against a stored value. Handles the legacy case
// where the stored value is still plaintext (pre-hashing databases): if it isn't
// a bcrypt hash, fall back to a constant string comparison.
export async function verifyPassword(plain: string, stored: string): Promise<boolean> {
  if (isHashed(stored)) {
    return bcrypt.compare(plain, stored);
  }
  return plain === stored;
}

// Generates a cryptographically secure human-friendly temporary password
// (no ambiguous chars).
export function generateTempPassword(length = 10): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  let out = "";
  for (let i = 0; i < length; i++) {
    out += chars[randomInt(chars.length)];
  }
  return out;
}
