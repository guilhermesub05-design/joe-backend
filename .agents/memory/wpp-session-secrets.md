---
name: WhatsApp session secrets
description: Baileys .wpp-session/ holds identity keys — never commit or ship in distribution zips
---

Baileys (WhatsApp Web) persists its auth state under `artifacts/api-server/.wpp-session/`
(`creds.json`, `app-state-sync-key-*`, `sender-key-*`, `session-*`, `pre-key-*`, etc.).
These are live cryptographic identity/session secrets for the linked phone.

**Rule:** `.wpp-session/` must be gitignored (root `.gitignore` has `.wpp-session/` and
`**/.wpp-session/`) and excluded from any distribution artifact.

**How to apply:** The Hostinger source zip builder (`.local/make-zip.mjs`) already lists
`.wpp-session` in its exclude array — keep it there. If these files ever appear tracked in
git, untracking needs a destructive `git rm --cached` (delegate to a background Project Task;
it's blocked in the normal sandbox).
