---
name: Password hashing & credentials retrieval
description: Passwords are bcrypt-hashed; consequences for legacy migration and the send-access credentials flow.
---

# Password hashing (bcryptjs)

User passwords are stored as bcrypt hashes (`bcryptjs`, not native `bcrypt` — pure JS so it bundles cleanly in the esbuild deploy bundle with no externalization). Helper lives in the api-server lib layer: hash, verify, `isHashed` (matches `$2[aby]$` prefix), and a temp-password generator.

## No plaintext password literals in source
The seed must never contain a plaintext password literal (task requirement + log-leak risk). The default admin is seeded from a **precomputed bcrypt hash constant** (hash of the shipped demo password), overridable via the `SEED_ADMIN_PASSWORD` env var. Never log the credential in the seed message.
**Why:** a hardcoded plaintext + logging it fails "no plaintext in code" and leaks the admin credential to logs.

## Legacy plaintext migration
Databases created before hashing hold plaintext passwords. Two safety nets convert them without locking anyone out:
- Seed on startup rehashes any user whose stored password isn't already a bcrypt hash.
- Login verify falls back to plaintext comparison when the stored value isn't hashed, then upgrades it to a hash on that successful login.
**Why:** the seeded admin (and real users) must keep working after the change; a hard cutover would reject everyone whose row still had plaintext.

## Send-access credentials flow cannot read passwords back
The admin "send access" feature (`GET /users/:id/credentials`) used to echo the stored plaintext password. Hashes are one-way, so it now **generates a fresh temporary password, persists its hash, and returns the plaintext once** in the delivered message.
**Why:** there is no way to recover the original password from a hash.
**How to apply:** any feature that needs to "show the user their password" must instead reset it to a new value — expect that calling the credentials endpoint changes the user's current password as a side effect (there is no self-service password-change UI yet).
