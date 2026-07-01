---
name: WhatsApp inbound media (images/stickers)
description: How incoming WhatsApp images/stickers are downloaded and served inline, and why history media often fails.
---

- Inbound image/sticker media is downloaded to disk in the background during message ingestion, then served via a streaming route and rendered as `<img>` in the chat thread.
- **Why history media is unreliable:** Baileys `downloadMediaMessage` needs encryption keys that expire; media attached to *history-sync* messages frequently 404s / fails to decrypt. Only media from *live* incoming messages downloads reliably. Downloads are wrapped in try/catch and failures are silently ignored — a broken image just shows a placeholder, never crashes ingestion.
- **How to apply:** never assume every image message has a downloadable file on disk; the serving route must return 404 when the file is absent, and the frontend must handle `onerror` gracefully.
- Media files are keyed per-conversation (`safeKey(jid)__safeKey(id).ext`) — filename keys are sanitized to strip path separators (traversal defense) and namespaced by JID so the same message id in different chats can't collide/overwrite.
