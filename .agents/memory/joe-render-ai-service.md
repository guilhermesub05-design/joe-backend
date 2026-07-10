---
name: JOE AI service on Render (Java/Spring AI)
description: User's separate Java backend for the JOE chat — quirks needed to keep it working end-to-end
---

The JOE chat in the frontend calls the user's own Java Spring service at `https://joe-ai-service.onrender.com/api/joe/suporte` (POST `{nomeUsuario, moduloDoSistema, duvida}`). Response is `{respostaAmigavel, passoAPasso, acaoSugeridaUI}`; the frontend shows `respostaAmigavel` + `passoAPasso`.

Durable lessons:
- Spring AI 1.1.0 + Boot 3.5.x with `spring-ai-starter-model-google-genai`. **The `/aprender` success message ("assimilou na Supabase") is hardcoded in the controller — a 200 does NOT prove persistence.** A ~0.12s response means `guardarExperiencia` is a no-op. Real fix delivered as paste-ready pom.xml + JoeBrainService.java: JdbcTemplate + plain `joe_conhecimento` table (no pgvector/embeddings — that path repeatedly failed for the user), knowledge injected into the system prompt. Needs SPRING_DATASOURCE_* on Render pointing at Supabase **Session pooler** (direct connection is IPv6-only, unreachable from Render). Bulk-training: parse the user's `.http` test packages and POST each payload with ~800ms throttle; re-send after persistence is live and verify rows in Supabase Table Editor.
- Google-side 503 "high demand" on gemini-2.5-flash is intermittent (can persist for minutes); the frontend retries 3x with backoff and shows a friendly PT-BR notice. When validating, retry a few times before concluding failure.
- The user's free-tier Gemini key also hits **429 quota** (`generate_content_free_tier_requests, limit: 20` on gemini-2.5-flash) — the Java service wraps it as HTTP 500 with the 429 in `trace`. Frontend now classifies quota (`/429|quota/i` on body or real 429 status) separately: waits ~25s between retries and shows a "limite do plano gratuito" PT-BR message instead of "alta demanda". Don't burn quota with validation loops — /aprender (DB write) doesn't use Gemini and is the reliable thing to verify.
- **Why the 500s happened:** Spring AI's default model is `gemini-2.0-flash`, which has **zero free-tier quota** (429, limit: 0). Fix: env var `SPRING_AI_GOOGLE_GENAI_CHAT_OPTIONS_MODEL=gemini-2.5-flash` on Render.
- Google's newer API keys can start with `AQ.` (not only `AIza`) and DO work with the generativelanguage API — verify via `GET /v1beta/models?key=` instead of judging by prefix.
- Debugging tip that worked: set `SERVER_ERROR_INCLUDE_MESSAGE=always` + `SERVER_ERROR_INCLUDE_STACKTRACE=always` on Render so the 500 body carries the full `Caused by:` (Render's log UI truncates stack traces). Remove after diagnosis.
- Render free tier spins down on inactivity — first request can take ~50s.

**How to apply:** if JOE chat 500s again, curl the endpoint from here, read `trace` in the JSON body (if the debug vars are still set), and check quota/model first.
