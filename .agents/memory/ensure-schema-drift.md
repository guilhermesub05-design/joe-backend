---
name: ensure-schema must track db schema
description: adding a column to a lib/db schema requires updating ensure-schema.ts or production writes 500
---

# ensure-schema.ts drift

The standalone deploy bundle has no migrations; `ensure-schema.ts` embeds hand-maintained DDL that runs on boot to provision Postgres (Supabase/Hostinger).

**Rule:** whenever a column is added/changed in a `lib/db/src/schema/*` table, you MUST also update `ensure-schema.ts` — both the `CREATE TABLE` block AND add an idempotent `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` (the ALTER is what patches *already-existing* production tables; CREATE only helps brand-new DBs).

**Why:** dev DBs are built with `drizzle push` so they always match the schema and hide the drift. Production only gets what ensure-schema emits. A missing column makes Drizzle's explicit-column SELECT/UPDATE fail → HTTP 500 "Erro interno" on the affected endpoint (e.g. settings/plan save worked in dev, 500 in prod because `plan`, `meta_ads_token`, `google_ads_token` were never emitted).

**How to apply:** after any schema change, grep ensure-schema.ts for every column of the changed table; add missing ones as `ALTER ... IF NOT EXISTS`. Idempotent ALTERs are safe on every boot.
