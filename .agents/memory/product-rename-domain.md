---
name: Product rename and production domain
description: Current product name and prod domain, superseding older IALEAD/ialeadapp references
---

The product is now branded **"Joe"** (visual identity: orange `#f15a24` + dark navy `#1b2a4d` robot mascot). Production domain is still **b2bapp.com.br** (Hostinger + Supabase).

**Superseded:** the app name went IALEAD → "B2B App" → **"Joe"**. The domain was `ialeadapp.com.br`, now `b2bapp.com.br`. Treat "Joe" / `b2bapp.com.br` as authoritative when older files conflict.

**Keep (NOT the app name):** "B2B AI" = distinct Pro campaign-intelligence module; "JOE" was already the in-app AI assistant (all plans) and now shares the product name; "B2B" as a business descriptor; "Meta Business Suite". Do not rename these.

**How to apply:** any hardcoded production URL (mobile `SITE_URL`, email links, CORS) must point to `b2bapp.com.br`. Login slogan is "Inteligência Comercial". Brand colors are inline hex (no CSS vars) in `artifacts/api-server/public/index.html`; primary orange `#f15a24`, darker `#dc4a12`, navy `#1b2a4d`. Success green / danger red / warning amber / B2B AI purple are semantic — leave them.
