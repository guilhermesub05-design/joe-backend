---
name: AI neutrality / impartiality guard
description: Every AI response must sell the CLIENT's products, never the B2B App itself.
---
The platform is a commercial-management tool the CUSTOMER uses to sell THEIR OWN
products/services. JOE and the whole B2B AI must be impartial and must NEVER promote,
recommend, or sell the "B2B App" product/plans/features.

**Why:** the owner does not want any AI acting as a salesperson for our own product —
the intelligence must focus 100% on the client's business, leads and offers.

**How to apply:** the rule is injected centrally in `getModel()` (lib/gemini.ts) via the
exported `NEUTRALITY_GUARD`, appended to any string `systemInstruction`. So every AI call
(JOE chat, lead scoring, copy, traffic plans, DISC, gestor, etc.) inherits it automatically —
do NOT re-add per route, and keep new AI calls going through `getModel` so they stay neutral.
JOE's own persona (routes/ai.ts SYSTEM_PROMPT) is framed as the USER's copilot, not "the
assistant of the B2B App".
