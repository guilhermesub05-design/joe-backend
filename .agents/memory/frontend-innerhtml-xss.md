---
name: Frontend innerHTML XSS
description: The vanilla SPA renders DB-backed data via innerHTML template literals — every user/DB string must be escaped.
---

The `artifacts/api-server/public/index.html` SPA builds most UI by assigning
template-literal strings to `element.innerHTML`. There is a hoisted `esc()`
helper (escapes `& < > "`) already defined in the file.

**Rule:** Any DB-backed or user-entered string interpolated into an `innerHTML`
template MUST be wrapped in `esc(...)` — names, roles, categories, product
names, DISC codes, chat text, etc. Numeric/enum-from-fixed-map values are lower
risk but escape anyway when the source is DB-backed.

**Why:** These fields are persisted and rendered in other users' sessions, so an
unescaped value like `<img src=x onerror=...>` in a seller/product name is
stored XSS. Code review repeatedly flags new renderers that forget `esc()`.

**How to apply:** When adding any new render function (cards, modals, lists),
grep the new block for `${...}` interpolations of `.name`/`.role`/`.category`/
`.product_name`/`disc_profile`/etc. and confirm each is `esc()`-wrapped before
shipping. Note: several pre-existing renderers (ranking, raffle, dashboard) are
still unescaped — do not assume the codebase is uniformly safe.
