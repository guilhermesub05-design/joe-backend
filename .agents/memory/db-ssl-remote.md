---
name: Remote Postgres SSL defaults
description: How the pg Pool decides SSL for remote managed Postgres (Supabase/Neon poolers) vs local/dev.
---

**Rule:** When `DATABASE_URL` has no explicit `sslmode` and the host is remote (not localhost), the pool forces `ssl: { rejectUnauthorized: false }`. If the URL has an explicit `sslmode` (or host is local), pass the connection string through untouched and let pg handle it natively.

**Why:** pg connects in *plaintext* when no sslmode is given — managed poolers (Supabase Session pooler, Neon) require TLS, and their CAs fail Node's default verification, so strict verification breaks non-technical deploys. TLS-without-CA-verify is a strict upgrade over the old plaintext default, while explicit sslmode still lets users opt into strict verification. Blanket `rejectUnauthorized:false` overriding explicit sslmode was rejected in code review as a TLS downgrade.

**How to apply:** Keep this logic in the shared db lib's pool config. If SSL cert errors appear in production logs, the fix is `?sslmode=no-verify` on the URL, not code changes. The API server boot also runs a `select 1` probe that logs the unwrapped error cause + PT-BR hint ("FALHA AO CONECTAR NO BANCO") — point users there when diagnosing external deploys.
