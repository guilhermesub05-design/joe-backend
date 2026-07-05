---
name: DISC value format inconsistency
description: seller disc_profile is stored in two incompatible formats; always normalize to a single letter before matching
---

# DISC profile value format

`sellers.disc_profile` is free-text and comes in TWO shapes depending on origin:
- Seed data (`seed.ts`): verbose — `"Dominante (D)"`, `"Influente (I)"`, `"Estável (S)"`, `"Conformidade (C)"`.
- Frontend seller form (`s-disc` select): single letter — `"D"`, `"I"`, `"S"`, `"C"`.

**Why:** the seed was written before the select was standardized to letters; both persist in real DBs.

**How to apply:** any logic that keys off DISC (matching, grouping, coloring, distribution) must normalize first. Use a `discLetter()` helper that extracts the letter: try `\(([DISC])\)` (parens form), then `\b([DISC])\b`, then first char. Never compare `disc_profile` directly to `"D"`.
