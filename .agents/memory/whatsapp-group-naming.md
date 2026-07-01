---
name: WhatsApp group naming & sender labels
description: How to resolve group titles vs sender names in the Baileys inbox store
---

In Baileys message events, `pushName` is the **sender's** display name — for a group
(`jid` ends `@g.us`) it is NOT the group title. Using it as the chat name mislabels groups.

**Rules (in `whatsapp.ts`):**
- Only apply `pushName` as the chat name for 1:1 chats. For groups, store it as the message
  `sender` (per-bubble label), never the chat name.
- Group titles come from `groups.upsert` / `groups.update` events, from history `chat.name`,
  or lazily via `sock.groupMetadata(jid).subject` (kicked off from `getWppChats` for any group
  still showing a placeholder).
- Centralize "is this a real name?" in `isPlaceholderName()` (empty, starts with `+`, or the
  generic `"Grupo"` fallback). Use it everywhere a resolved name might override the current one.

**Why:** Without this, group chats were named after whoever sent the last message and group
JIDs rendered as `+<groupid>`.
