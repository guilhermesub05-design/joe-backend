---
name: Gemini key config (primary + daily-quota fallback)
description: How Gemini API keys are configured, made platform-global, and auto-fail over on 429.
---
Gemini keys are a PLATFORM-GLOBAL resource, not per-tenant. Only the platform
owner's (lowest-id admin, `getPlatformOwnerId()`) settings row controls the active
runtime keys. Other tenants can store values in their own settings row but those
never affect runtime — the save handler only calls `configureGeminiKeys` when the
saver's ownerId equals the platform owner.

**Why:** the original behavior was env-only (`GEMINI_API_KEY`), i.e. one key for the
whole deployment. Making it per-tenant would fragment quota and confuse billing;
keeping it global matches the pre-existing single-key model while letting the owner
override + add a backup from the UI.

**How to apply:**
- Runtime key state lives in `lib/gemini.ts`: `primaryKey` (defaults to env),
  `fallbackKey`, `quotaExhaustedDay`. `activeKey()` returns the fallback only for the
  rest of the calendar day after a 429, then auto-resets to primary next day.
- On a 429/quota error, `geminiUserError()` calls `markGeminiQuotaExhausted()` and
  returns a switch-aware PT-BR message (switching / both-exhausted / no-fallback).
- Changing the primary key clears `quotaExhaustedDay` so a rotated key retries the
  same day instead of staying on fallback.
- Keys load at boot via `loadGeminiKeysFromDb()` (called in index.ts after seed).
- Secrets NEVER leave the server: GET /settings returns only `gemini_configured` /
  `gemini_fallback_configured` booleans (same mask pattern as email_pass). Saving
  uses the `secretUpdate()` mask helper: absent=keep, mask(••••••••)=keep, empty/null=
  clear, else store. Frontend sends `gemini_key`/`gemini_fallback_key` only when the
  input differs from the mask.
