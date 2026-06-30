---
name: Drizzle numeric fields return strings
description: numeric() columns in Drizzle/PostgreSQL return JS strings, not numbers — must parseFloat before responding
---

Drizzle ORM maps PostgreSQL `numeric`/`decimal` columns to JavaScript `string` in TypeScript (to avoid floating-point precision loss). This means values like `revenue`, `valor`, `target`, and `commissionRate` come back from `db.select()` as strings.

**Why:** PostgreSQL numeric precision doesn't fit in JS float64; Drizzle returns strings to preserve exact decimal values.

**How to apply:** Always `parseFloat(s.revenue)` (etc.) before sending these values in JSON responses. Otherwise the client receives a string like `"15000.00"` instead of the number `15000`.
