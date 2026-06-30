---
name: OpenAPI naming collision
description: Orval auto-generates schema names from operationIds; clashing component names cause TS2308
---

For each operation with a body/response, Orval generates TypeScript types named `<OperationIdPascal>Body` and `<OperationIdPascal>Response` in `generated/types/`. The `lib/api-zod` barrel re-exports both with `export *`. If a component in `components/schemas` uses the same name, you get:

```
error TS2308: Module "./generated/api" has already exported a member named 'LoginResponse'.
```

**Why:** Orval auto-derives names from operationIds. Naming a schema `LoginResponse` when there's a `login` operationId causes a collision in the barrel export.

**How to apply:** Always use entity-shaped names for components (e.g. `AuthResult` instead of `LoginResponse`, `NoteInput` instead of `CreateNoteBody`). Never name a schema `<OperationIdPascal>Body` or `<OperationIdPascal>Response`.
