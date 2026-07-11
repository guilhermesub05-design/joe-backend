---
name: Per-tenant email (Gmail/Outlook/custom SMTP)
description: How outbound email is configured per owner in settings, provider presets, and password masking
---

Outbound email (meetings, proposals, commissions) sends from EACH owner's own
SMTP settings, not a single global account. Config lives in the settings table
(emailProvider/emailUser/emailPass/emailFrom/emailHost/emailPort).

**Provider presets** (`EMAIL_PROVIDERS` in email.ts): gmail = smtp.gmail.com:465,
outlook = smtp-mail.outlook.com:587, custom = user-supplied host/port. Gmail/Outlook
require an app password, not the account login password.

**API:** `sendEmailForOwner(oid, input)` and `isEmailConfiguredForOwner(oid)`.
Env SMTP_* vars are only a fallback when the owner has no per-tenant config.

**Password masking (critical):** GET /settings must NEVER return the stored
password. Expose a boolean `email_configured` + a `'••••••••'` mask instead. On
POST, treat the mask value as "unchanged" (isRealSecret helper) so a partial save
doesn't wipe the stored password. Normalize provider via normProvider.

**Why:** returning the raw password leaks a credential to the client; and naive
full-overwrite on save wipes the password whenever the user edits any other field.

**Outlook personal is dead (2026):** Microsoft disabled basic SMTP auth for
personal Outlook/Hotmail — server replies `535 5.7.139 ... basic authentication
is disabled` no matter the password. Microsoft 365 business works only if the
tenant admin enables "Authenticated SMTP". Recommend Gmail app password or
Hostinger custom SMTP (smtp.hostinger.com:465). `friendlySmtpError()` in
email.ts maps this and other SMTP errors to clear PT-BR messages.
