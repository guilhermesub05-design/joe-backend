---
name: WhatsApp media auth via signed media token
description: Why inline <img>/<video> media routes need a scoped signed token (NOT the session token) in the query
---

Inline media (WhatsApp images/stickers/videos) is served by `GET /api/whatsapp/media`,
rendered in the SPA as `<img src>` / `<video src>`. Browsers CANNOT attach the
`Authorization: Bearer` header to those element requests, so a header-only auth
returns 401 and every image shows "🖼️ Imagem indisponível".

**Rule:** authorize media via a SHORT-LIVED, HMAC-SIGNED media token passed as
`?mtoken=`, scoped to one owner. NEVER put the primary session token in a URL.

**Why:** the session token in a query string leaks into server/access logs,
browser history, referrers, and copied links — a real credential-exposure risk
flagged in code review. The signed media token grants only media access, expires
fast (~30 min), and is verified with timing-safe HMAC (SESSION_SECRET). This has
regressed more than once ("ficando indisponíveis novamente") because the
query-based fallback tends to get dropped when auth is refactored.

**How to apply:**
- Mint via `GET /api/whatsapp/media-token` (session-authed) → returns `{token, expires_in_ms}`.
- Frontend caches it (`ensureMediaToken()`), refreshes near expiry, appends `&mtoken=`.
- `requireAuth` only honors `mtoken` when the path ends with `/whatsapp/media`, and
  builds a minimal owner-scoped session from it — it must NOT authorize other routes.
- Any new route consumed by a raw `<img>`/`<video>`/`<a download>` tag (not the
  fetch() wrapper) needs the same scoped-token path, OR must fetch→blob.
- Distinct from expired history-sync media (whatsapp-inbound-media.md): 401 = auth
  problem, 404 = file not on disk (expired/never downloaded).
