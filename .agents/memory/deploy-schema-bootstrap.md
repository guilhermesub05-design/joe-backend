---
name: Standalone deploy must bootstrap its own schema
description: Why the Hostinger deploy bundle auto-creates tables on boot and how to keep it in sync
---

The Hostinger deploy is a single esbuild bundle + minimal package.json — it does
NOT run `drizzle-kit push`, and there are no bundled SQL migration files. So a
fresh external PostgreSQL has NO tables, and `seed()` (INSERT-only) fails with
`relation "users" does not exist`, which surfaces to the frontend as a generic
"Erro de conexão" on the login screen.

**Rule:** the server creates its schema idempotently on boot (before seed) via an
embedded DDL string that runs each statement and ignores duplicate-object errors
(42P07 table, 42710 enum type, 42P06 schema). See `src/lib/ensure-schema.ts`.

**Why:** shared hosts (Hostinger) give MySQL, not Postgres, and provide no
migration toolchain. The deploy must be turnkey: point DATABASE_URL at any empty
Postgres and it provisions itself.

**How to apply:** the embedded DDL is a manual copy of `drizzle-kit generate`
output. Whenever `lib/db` schemas change, regenerate (`cd lib/db && npx
drizzle-kit generate`) and update the SCHEMA_SQL constant, or new columns/tables
silently won't exist on fresh deploys. Verify by booting the bundle against a
brand-new empty database and confirming tables + a 200 login.

**Also:** this app is Postgres-only (Drizzle node-postgres). It cannot use
Hostinger's MySQL. Users need an external managed Postgres (e.g. Neon free tier)
and must set DATABASE_URL to it.
