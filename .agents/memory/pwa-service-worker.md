---
name: PWA service worker strategy
description: the durable caching rules the B2B App service worker must always preserve
---

# PWA / service worker (B2B App)

The web CRM (SPA served at root `/`) is an installable PWA.

**Rules the service worker MUST always keep:**
- **Never cache `/api/*`** — return early so CRM data is always fetched live.
- **Network-first** for same-origin content; cache is only an offline fallback.
- Offline shell (`index.html`) fallback only for `mode === "navigate"`, never for assets.

**Why:** cache-first would serve a stale `index.html` and re-introduce bugs like the old refresh/logout issue, and would make live CRM data go stale during testing. Network-first keeps testing accurate while still enabling install/offline.

**How to apply:** when changing caching, bump the `CACHE` version constant and preserve the rules above.
