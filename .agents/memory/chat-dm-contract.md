---
name: War Room / DM chat frontend↔backend contract
description: Field/param names the SPA expects for /api/chat and /api/dm — mismatches silently break chat.
---

The static SPA (`artifacts/api-server/public/index.html`) and the Express routes must agree
on these names or the War Room / DM chat renders blank and POSTs 400 with no visible error.

**Contract the frontend uses:**
- War Room: `GET /api/chat` → items with `author`, `content`, `createdAt`. `POST /api/chat` body `{author, content, channel}`.
- DM: `GET /api/dm?me=<name>&with=<name>` → `author`/`content`. `POST /api/dm` `{me, with, content}`.
  `GET /api/dm/unread?me=<name>` → `{count, byUser}`.
- DM identity is by **user name** (not seller id). Frontend resolves seller id → name before calling.

**Why:** DB columns are `user`/`text` (chat) and `fromUser`/`toUser`/`text` (dm). Routes now
accept both the DB-native names and the frontend aliases and always return the aliases too.

**How to apply:** if you change either side, keep the alias mapping in `chat.ts` /
`private_messages.ts`. Don't rename to only DB-native names — the SPA reads the aliases.
