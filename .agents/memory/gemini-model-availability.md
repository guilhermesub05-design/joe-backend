---
name: Gemini model availability (own-key)
description: gemini-1.5-flash is retired on current Google API keys; verify model names via ListModels before hardcoding.
---

# Gemini model availability with own GEMINI_API_KEY

When using the official `@google/generative-ai` SDK with a user's own `GEMINI_API_KEY`
(no Replit proxy), **`gemini-1.5-flash` returns 404** ("not found for API version v1beta")
on current keys — Google retired the 1.5 line.

**Rule:** Don't hardcode a Gemini model name from memory. Verify what the key supports first:

```
GET https://generativelanguage.googleapis.com/v1beta/models?key=$GEMINI_API_KEY
```

Filter for models whose `supportedGenerationMethods` includes `generateContent`.

**Why:** A hardcoded deprecated model makes every AI route fail at runtime with a 404 even
though the key is valid and `isGeminiConfigured()` returns true.

**Current choice:** `gemini-2.5-flash` is the stable flash equivalent and works on current keys.
Consider making the model an env var to avoid future deprecation breakage.
