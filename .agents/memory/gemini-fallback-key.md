---
name: Gemini key config (primary + same-request reserve failover)
description: How Gemini API keys are configured, made platform-global, and fail over to the reserve key.
---
Gemini keys are a PLATFORM-GLOBAL resource, not per-tenant (single deploy).
ANY admin who saves a key activates it immediately at runtime — the old
`oid === getPlatformOwnerId()` gate was REMOVED because it silently dropped the
saved key when the saver wasn't the lowest-id admin (the "IA não responde even
with a valid key" bug). At boot, `loadGeminiKeysFromDb()` prefers the platform
owner's row but falls back to the most recent settings row that actually has a
key (`or(isNotNull(geminiKey), isNotNull(geminiFallbackKey))`), else env.

**Why relaxed:** for a single Hostinger deploy, "which admin owns the global key"
is ambiguous and the strict gate caused saved keys to never take effect. If true
multi-tenant isolation is ever needed, define an explicit key-owner policy.

**Why:** the original behavior was env-only (`GEMINI_API_KEY`), i.e. one key for the
whole deployment. Making it per-tenant would fragment quota and confuse billing;
keeping it global matches the pre-existing single-key model while letting the owner
override + add a backup from the UI.

**How to apply:**
- Runtime key state lives in `lib/gemini.ts`: `primaryKey` (defaults to env),
  `fallbackKey`, `quotaExhaustedDay`.
- `getModel()`/`getSupportModel()` return a transparent FAILOVER PROXY
  (`makeFailoverModel`) that wraps the only call patterns used in routes
  (`generateContent`, `startChat().sendMessage`, `startChat().sendMessageStream`).
  On a key-related failure it retries with the OTHER key in the SAME request via
  `withKeyFallback()` — so the reserve key just works with zero call-site changes.
- Failover triggers for ANY key-resolvable error, classified by `isKeyFailure()`:
  429/quota, invalid/expired key, and 403/permission-denied. NOT generic 400s
  (those are prompt bugs and must surface). **Why:** the old logic only switched on
  429 and only on the NEXT request, so an invalid/expired primary key never used the
  reserve — the exact "chave reserva não funciona" bug.
- `activeKey()` still returns the fallback for the rest of the calendar day after a
  primary key-failure marks `quotaExhaustedDay` (set inside `withKeyFallback`), so
  subsequent requests skip the known-bad primary; auto-resets to primary next day.
- On a final 429/quota error, `geminiUserError()` returns a switch-aware PT-BR
  message (switching / both-exhausted / no-fallback).
- Changing the primary key clears `quotaExhaustedDay` so a rotated key retries the
  same day instead of staying on fallback.
- Keys load at boot via `loadGeminiKeysFromDb()` (called in index.ts after seed).
- Secrets NEVER leave the server: GET /settings returns only `gemini_configured` /
  `gemini_fallback_configured` booleans (same mask pattern as email_pass). Saving
  uses the `secretUpdate()` mask helper: absent=keep, mask(••••••••)=keep, empty/null=
  clear, else store. Frontend sends `gemini_key`/`gemini_fallback_key` only when the
  input differs from the mask.
