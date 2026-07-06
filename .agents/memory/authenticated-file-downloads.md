---
name: Authenticated file downloads & attachment URLs
description: Why header-only-auth static routes can't be opened via anchors, and why attachment URLs must be server-derived.
---

# Authenticated file downloads & attachment URLs

When a file-serving route sits behind auth that only reads the `Authorization: Bearer`
header (this app's global `requireAuth`), a plain `<a href>` / `window.open` navigation
returns 401 — browser navigation does not carry the header. Download via an
authenticated `fetch()` → `blob` → object URL instead (the SPA fetch wrapper injects
the token automatically).

**Why:** the SPA fetch wrapper only adds the Bearer header to `fetch`/XHR, never to
top-level navigations, so anchor clicks to `/api/uploads/*` silently 401'd.

**How to apply:** for any protected download in the SPA, fetch the blob and trigger a
synthetic `<a download>`; do not link directly.

## Attachment URL trust
Never persist a client-supplied file `url`. Derive it server-side from the sanitized
stored filename (`/api/uploads/<basename>`), validate the name charset, and serve with
`Content-Disposition: attachment` + `X-Content-Type-Options: nosniff`.

**Why:** accepting client `url` let an attacker store a `javascript:` URL that would run
when another user clicked the attachment (stored XSS); inline-served HTML/SVG uploads
could also execute in the app origin.
