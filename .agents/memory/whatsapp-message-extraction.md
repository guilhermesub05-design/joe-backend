---
name: WhatsApp message extraction (Baileys)
description: Why some inbox messages silently disappear and how to prevent it
---

# WhatsApp inbox: messages silently dropped

**Rule:** Before extracting text from a Baileys `proto.IMessage`, always unwrap container message types first. Ingest drops any message whose extracted text is empty (`if (!text) return`), so a wrapped message with no top-level `conversation`/`extendedTextMessage` vanishes from the inbox entirely.

**Why:** Modern WhatsApp routinely wraps real messages inside containers:
`ephemeralMessage` (disappearing messages), `viewOnceMessage` / `viewOnceMessageV2` / `viewOnceMessageV2Extension`, `documentWithCaptionMessage`, `deviceSentMessage` (multi-device echoes), and edited messages (`editedMessage.message` / `protocolMessage.editedMessage`). Reading only top-level fields returns "" for all of these → they never reach the store. This was the cause of "some messages don't appear at all."

**How to apply:** Unwrap recursively (loop a few times, containers can nest) to the innermost `.message`, then run text extraction. Also handle poll/contacts/interactive-reply types. And parse `messageTimestamp` defensively: it's a plain number for live events but a Long-like object in `messaging-history.set`, so call `.toNumber()` when present or ordering/sorting breaks.
