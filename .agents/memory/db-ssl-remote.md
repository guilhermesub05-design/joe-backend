---
name: Remote Postgres SSL defaults
description: How the pg Pool decides SSL for remote managed Postgres (Supabase/Neon poolers) vs local/dev.
---

**Rule:** When `DATABASE_URL` has no explicit `sslmode` and the host is remote (not localhost), the pool forces `ssl: { rejectUnauthorized: false }`. If the URL has an explicit `sslmode` (or host is local), pass the connection string through untouched and let pg handle it natively.

**Why:** pg connects in *plaintext* when no sslmode is given — managed poolers (Supabase Session pooler, Neon) require TLS, and their CAs fail Node's default verification, so strict verification breaks non-technical deploys. TLS-without-CA-verify is a strict upgrade over the old plaintext default, while explicit sslmode still lets users opt into strict verification. Blanket `rejectUnauthorized:false` overriding explicit sslmode was rejected in code review as a TLS downgrade.

**How to apply:** Keep this logic in the shared db lib's pool config. If SSL cert errors appear in production logs, the fix is `?sslmode=no-verify` on the URL, not code changes. The API server boot also runs a `select 1` probe that logs the unwrapped error cause + PT-BR hint ("FALHA AO CONECTAR NO BANCO") — point users there when diagnosing external deploys.

**Connection-hang trap:** a pg Pool with no `connectionTimeoutMillis` hangs on an unreachable DB until the OS/gateway TCP timeout (~2 min), which reaches the user as a *generic* frontend "erro de conexão" with no cause. Always set a short `connectionTimeoutMillis` (10s) so it fails fast, and every DB-touching route (esp. login) must try/catch and return JSON — an unhandled throw becomes a non-JSON 500 that `r.json()` can't parse, again masked as "erro de conexão". A public `/api/health/db` endpoint lets non-technical users diagnose the real cause without reading host logs.

**Env var name is the #1 deploy blocker (not the value):** non-technical users on Hostinger routinely name the DB var `SUPABASE_URL` instead of `DATABASE_URL`, so the app reports "não configurada" even though a valid URI is present. The db lib now resolves `DATABASE_URL` first, then falls back to `SUPABASE_URL` *only when it matches `^postgres(ql)?://`* (never grab the https REST URL Hostinger's Supabase integration injects). An unencoded `@` inside the password (e.g. `Blocoosv@dios2015`) is NOT a problem — both WHATWG `new URL()` and `pg-connection-string` split on the LAST `@`, so it parses correctly without `%40`.

**Diagnostic endpoints must be no-cache:** `/api/health/db` (and any config-status endpoint) must send `Cache-Control: no-store` + `Pragma: no-cache`. Without it the browser serves the stale pre-fix response after a redeploy, so the user re-checks, sees the old error, and concludes "nada mudou" — a confusing false negative that burns a whole round-trip. Tell users to hard-refresh (Ctrl+F5) too.
