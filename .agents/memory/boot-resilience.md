---
name: Boot resilience for external deploys (Hostinger)
description: Why the API server must not hard-crash at import when DATABASE_URL/PORT are missing.
---

The server must start its HTTP listener even when `DATABASE_URL` (or `PORT`) is absent.

**Why:** Hostinger (and similar platforms) boot the app during the deploy/"construção"
step to verify health. If module-load code `throw`s on a missing `DATABASE_URL`/`PORT`,
the process dies before `app.listen`, the health check never gets HTTP 200, and the
deploy fails at the build stage. Two deploys failed this way before the fix.

**How to apply:**
- `lib/db/src/index.ts` must NOT throw when `DATABASE_URL` is unset — build the Pool
  resiliently and export `isDatabaseConfigured`. DB queries then fail only at runtime.
- `artifacts/api-server/src/index.ts` defaults `PORT` (8080) instead of throwing, logs a
  warning when `isDatabaseConfigured` is false, and skips `seed()` in that case.
- The Replit dev workflow always provides both vars, so this is invisible in dev.
- Do not re-introduce import-time env `throw`s in shared libs — it breaks deploy health checks.
