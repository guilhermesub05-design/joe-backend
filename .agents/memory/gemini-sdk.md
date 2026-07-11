---
name: Gemini SDK (@google/genai)
description: Which Gemini SDK the API uses, why, the Replit-proxy quirk, and the Node version constraint it imposes on deploys.
---

# Gemini SDK

The API's `gemini.ts` uses **`@google/genai`** (modern SDK), not the deprecated `@google/generative-ai`.

**Replit AI proxy quirk (dev testing only):** the modelfarm proxy (`AI_INTEGRATIONS_GEMINI_BASE_URL`, e.g. `http://localhost:1106/modelfarm/gemini`) expects requests at `{baseUrl}/models/...`. Only `@google/genai` with `httpOptions: { baseUrl, apiVersion: "" }` produces that path. The OLD SDK hard-codes `/v1beta` and always 400s against the proxy — that's why it could never be tested against Replit's proxy.

**Why the wrapper stays:** `getModel()`/`getSupportModel()` return a hand-rolled interface (`generateContent(str)→response.text()`, `startChat({history}).sendMessage/sendMessageStream`) so call sites never change and primary/fallback key failover is preserved. Migrating the SDK means editing only `gemini.ts`, never the routes.

**Prod vs dev:** proxy mode activates only when `GEMINI_BASE_URL`/`AI_INTEGRATIONS_GEMINI_BASE_URL` is set (dev). On standalone prod (Hostinger/Render) those are absent, so it uses Google's default endpoint with the real `GEMINI_API_KEY` — a real Google key is mandatory there.

**Node constraint:** `@google/genai` requires **Node >=20**. The deploy zip `engines` (in `.local/make-deploy-zip.mjs`) and any host must be >=20, or install/runtime breaks. The old SDK allowed Node 18; do not regress the engines field.
