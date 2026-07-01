---
name: Frontend api() helper never throws on HTTP errors
description: The index.html api() fetch wrapper resolves r.json() regardless of status, so try/catch cannot detect 4xx/5xx.
---

The single-page frontend's `api(method,url,body)` helper in `artifacts/api-server/public/index.html` does `fetch(...).then(r=>r.json())` with no `r.ok` check.

**Why:** It never rejects on HTTP 4xx/5xx — it resolves with the parsed error body. So wrapping a call in `try/catch` will NOT catch server errors; the success branch runs with an error payload.

**How to apply:** When a handler needs to react to server errors, branch on the response body instead of relying on catch — e.g. `const r=await api(...); if(r.error){...}`. Endpoints in this app return `{error: "..."}` on failure. Do not change the global helper to throw; many existing callers depend on it resolving.
