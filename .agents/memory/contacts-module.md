---
name: Contacts (base de clientes) module
description: How the Contatos client-database module links to leads and behaves on delete.
---

- `contacts` table is the durable client base; `leads.contact_id` is a nullable soft link (no FK constraint).
- Deleting a contact must first null out `leads.contact_id` for its leads, then delete the contact — leads are never cascade-deleted (they represent real pipeline value).
- **Why:** a client can exist without deals and deals must survive client removal; the module's whole purpose is a persistent client history that deals attach to over time.
- Frontend: lead modals (create + detail) populate the "Cliente vinculado" select lazily via `ensureContactsLoaded()` — the `contacts[]` array is otherwise only filled by the Contatos tab loader, so opening a lead from Kanban first would show an empty select.
