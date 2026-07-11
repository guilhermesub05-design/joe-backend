---
name: Authorization identity source
description: Role guards must derive identity from the validated session, never from client-supplied headers
---

Rule: any role/permission guard must resolve the requesting user from the
Bearer-validated session (`req.user`, set by requireAuth), never from a
client-supplied header or body field.

**Why:** the users admin routes once resolved identity from an `x-user-email`
header sent by the SPA — any logged-in low-privilege user could spoof it and
gain admin (privilege escalation). Fixed by deriving the email from the
session; the header is now ignored (SPA still sends it — harmless dead signal).

**How to apply:** when adding a new admin/gestor-guarded route, chain it after
requireAuth and resolve the DB user from `req.user.email`. Grep for
`x-user-email` before trusting any request-supplied identity.

Related rule: deleting a user must also revoke all their sessions (sessions
table by userId), or their tokens stay valid until expiry. Self-deletion is
allowed; the only invariant is "never zero admins".
