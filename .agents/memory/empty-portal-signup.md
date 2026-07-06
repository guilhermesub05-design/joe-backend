---
name: Empty-portal signup / multi-tenancy
description: Why new portals must start empty and how company name is captured at signup
---

Multi-tenancy is implemented via a nullable `owner_id` on every data table (leads, sellers, contacts, products, sales, settings, chat, audit, etc.). Each user = one portal; `ownerId = user.id`; admins can impersonate via `x-portal-id`. All data routes filter by `ownerId`. This isolation is correct.

**The "new users still see data" bug was NOT an isolation bug** — it was `seed.ts` inserting demo sellers + a global settings row with NO ownerId. The boot-time backfill UPDATE in ensure-schema (`SET owner_id = first admin WHERE owner_id IS NULL`) then handed those orphan rows to the admin, polluting the main portal on the 2nd boot.

**Rule:** never seed demo/business data (sellers, leads, settings) in a multi-tenant SaaS. Seed only the admin user. `GET /settings` already returns `DEFAULT_SETTINGS` when a portal has no row, so no settings seed is needed.

**Why:** any row inserted without an explicit ownerId becomes an orphan that the backfill assigns to the first admin — a cross-portal data leak from the operator's perspective.

**Company name:** signup requires `company`, stored in nullable `users.company`. It flows through `/login`, `/signup`, `/me` response user objects and is shown in the sidebar (`#user-company`). No session-schema change needed since those routes read the user row.
