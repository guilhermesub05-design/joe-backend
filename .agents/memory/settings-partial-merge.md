---
name: Settings partial-merge
description: The singleton settings row must be updated as a partial merge, never a full overwrite.
---

`POST /settings` upserts a single settings row that holds many unrelated
fields (branding, prices, meta, WhatsApp tokens, HubSpot token, module flags).

**Rule:** Only overwrite a column when its key is actually present in the
request body (`Object.prototype.hasOwnProperty`). Missing keys must keep the
existing stored value (fall back to defaults only when there is no row yet).
Nested groups like `modules` must merge per sub-key too — a partial
`{modules:{roleta:false}}` must not reset the other flags.

**Why:** The UI saves subsets of settings from different screens (e.g. the
Integrações screen saves only the HubSpot token; the Settings screen omits
masked tokens shown as `••••••••`). A full-record overwrite silently nulled the
unsent fields, which wiped the HubSpot/WhatsApp tokens and made integrations
"stop working" after any unrelated save.

**How to apply:** Whenever you add a new settings field, wire it into the same
present-key-guarded merge; never assume the client sends the full object.
