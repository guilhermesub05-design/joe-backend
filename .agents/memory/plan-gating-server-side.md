---
name: Plan gating must be server-side
description: The subscription plan (free/standard/pro) gates features; enforce it on the server, not only in the browser.
---

# Plan (free/standard/pro) gating

The active subscription plan is persisted in `settings.plan` (single settings row) — this is the server-side source of truth. The frontend caches it in `localStorage('b2b_plan')` and mirrors it via `applyPlan()`, but that is only UX.

**Rule:** any feature that is "exclusive to plan X" MUST be enforced server-side, not just hidden in the UI. Client-side gating (nav locks, `accessGuard`) can be bypassed by calling the API directly.

**Why:** the B2B AI module was initially gated only in `index.html`; any authenticated user could still call `/api/b2b/*` directly. Fixed by adding a `requirePro` middleware (`router.use`) in the b2b routes that reads `settings.plan` and returns 403 when it is not `pro`.

**How to apply:**
- Persist the plan in `settings.plan`; read/write it through `GET`/`POST /api/settings` (partial-merge, validated against `free|standard|pro`).
- For a Pro-only route group, add a middleware that loads the settings row and 403s when `plan !== 'pro'`.
- Frontend `selectPlan()` must POST the plan to `/api/settings`; `loadSysSettings()` applies `sysSettings.plan` on load so the server value wins over stale localStorage.
