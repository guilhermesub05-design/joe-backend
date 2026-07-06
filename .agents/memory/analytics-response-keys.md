---
name: Analytics response key names
description: Frontend must use the exact snake_case keys /api/analytics returns
---
`/api/analytics` returns the monthly goal target as `meta_alvo` (not `meta`), plus `mrr`, `meta_leads`, `meta_reunioes`, `meta_atual`, `meta_pct`.

**Why:** the dashboard SPA long read `ar.meta` (undefined) and silently fell back to a hardcoded 50000, ignoring the saved monthly goal. Fixed to `ar.meta_alvo`.

**How to apply:** when wiring any dashboard KPI to analytics, grep the actual `res.json({...})` in `routes/analytics.ts` for the exact key — don't assume the frontend variable name matches the API key.
