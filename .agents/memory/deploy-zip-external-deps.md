---
name: Deploy zip external deps must mirror esbuild externals
description: Why the hand-built Hostinger deploy zip's package.json must list every esbuild-externalized runtime package
---

The api-server ships to Hostinger as a curated zip (`.local/make-deploy-zip.mjs`)
containing `dist/index.mjs` + a hand-written minimal `package.json`. The host
runs `npm install` then `node dist/index.mjs`.

**Rule:** every package left `external` in `build.mjs` that is actually imported
at runtime MUST be listed in the deploy zip's `package.json` dependencies, or the
host boot fails with `Cannot find module '<pkg>'`.

**Why:** esbuild does not inline externalized packages; they become bare runtime
`import`/`require` calls resolved from `node_modules` at boot. The deploy zip has
no `node_modules`, so `npm install` must fetch them. `build.mjs` externalizes
`@google/*` and `@whiskeysockets/baileys` (among others). When the Gemini SDK was
switched to `@google/generative-ai` it was externalized but NOT added to the
deploy `package.json`, so Hostinger `npm install` skipped it and boot crashed.

**How to apply:** after adding/swapping any runtime dep that matches a `build.mjs`
external glob (notably `@google/*`, baileys), also add it (with the installed
version) to the dependencies block in `.local/make-deploy-zip.mjs`. Verify by
extracting the zip to /tmp, `npm install`, then `PORT=xxxx node dist/index.mjs` —
a clean boot logs "Server listening" with no MODULE_NOT_FOUND.
