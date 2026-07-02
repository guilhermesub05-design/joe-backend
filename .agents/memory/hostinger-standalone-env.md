---
name: Hostinger standalone deploy env vars
description: Runtime env vars (SMTP, API keys) must be set on Hostinger too, not only in Replit
---

The IALEAD CRM api-server is deployed to Hostinger as a standalone Node app (zip `b2b-app-deploy.zip` + Supabase Postgres), NOT through Replit's runtime. Replit integrations proxy is unavailable in that production.

**Rule:** any feature that reads `process.env.*` at runtime (e.g. email SMTP: `SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PASS/MAIL_FROM`; `GEMINI_API_KEY`, `DATABASE_URL`) needs those vars set BOTH in Replit (for dev testing) AND in the Hostinger environment for prod to work.

**Why:** the app runs outside Replit in prod, so secrets stored only in Replit do not reach the deployed instance. Portable creds (plain SMTP or provider API keys) are required — do not rely on Replit-managed integration proxies for prod paths.

**How to apply:** when adding an env-dependent feature, always tell the user to also add the same vars on Hostinger, and make the server degrade gracefully (clear error) when they are missing.
