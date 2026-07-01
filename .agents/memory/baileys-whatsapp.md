---
name: Baileys WhatsApp Web integration
description: How the QR-based WhatsApp Web (Baileys) session is wired in api-server and its build/runtime constraints
---

# Baileys WhatsApp Web (QR) integration

The api-server supports two WhatsApp channels: a real WhatsApp Web QR session
(`@whiskeysockets/baileys`) and the official Meta Cloud API. The QR session is
managed as an in-memory singleton in `artifacts/api-server/src/lib/whatsapp.ts`.

## Constraints & gotchas

- **Persistent process required.** The QR session holds a live socket in memory
  and reconnects using creds saved by `useMultiFileAuthState` under
  `.wpp-session/` (cwd-relative). It cannot run on shared PHP hosting — needs a
  long-lived Node process (VPS / Railway / Render / Replit). This is why the
  delivered README calls out Node/VPS explicitly.

- **esbuild externalization.** `baileys`, `jimp`, and `link-preview-js` must stay
  in the `external` array in `build.mjs` — they use dynamic requires that break
  when bundled. Baileys also warns about a missing optional `sharp` peer; harmless
  for text-only sending.

- **Singleton race safety.** Use a module-level `generation` counter bumped on
  every `startWppSession()` and `disconnectWppSession()`. Capture `myGen` +
  `currentSock` and ignore any `connection.update` event where
  `myGen !== generation || sock !== currentSock`. Without this, overlapping
  reconnect cycles let stale events clobber the live session's status/number.

- **Send routing.** `POST /whatsapp/send` prefers the QR session when connected,
  but a QR send exception must fall through to the Cloud API (if configured)
  before returning an error — do not fail hard on the QR path.

**Why:** WhatsApp Web sessions are stateful and flaky (transient disconnects,
reconnect storms); the generation guard and fallback chain were added after a
code review flagged race conditions and an incomplete fallback.
