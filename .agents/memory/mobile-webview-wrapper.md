---
name: Mobile app is a native WebView wrapper
description: The B2B App mobile artifact wraps the existing web SPA; native login SSOs into the WebView via a URL hash token
---

The mobile artifact (`artifacts/mobile`, Expo) is NOT a reimplementation of the CRM — it is a thin native shell around the existing web SPA served by `api-server`.

**Flow:** native login screen → `POST {SITE_URL}/api/login` → token in `expo-secure-store` → WebView loads `{SITE_URL}/#access_token={token}`. The web SPA's handoff IIFE (end of `index.html`) reads `#access_token`, stores it as `b2b_token`, strips the hash, and calls `restoreSession()`.

**Why it works:** `index.html` globally patches `window.fetch` to inject `Authorization: Bearer <authToken>`, so `restoreSession()`'s bare `fetch('/api/me')` is authenticated. If you ever remove that patch, the SSO handoff (and normal page refresh) silently breaks and the site shows its own login inside the WebView.

**SITE_URL** (`constants/config.ts`): `EXPO_PUBLIC_SITE_URL` override → dev uses `https://$EXPO_PUBLIC_DOMAIN` (Replit dev domain) → prod default `https://b2bapp.com.br`. The production site must be redeployed with the handoff code or native SSO won't work outside dev.

**Logout sync:** injected JS posts `logout` to native only when `#login-screen` is visible AND `b2b_token` is absent — this avoids a false logout during the initial handoff (token present).

**How to apply:** treat CRM feature work as web-only (edit `index.html` + api routes); the mobile app inherits it automatically through the WebView. Only touch `artifacts/mobile` for native concerns (login, signup, push, splash, deep links).

**Native login is its own screen, separate from the web login.** The native login/signup (`app/index.tsx` + `AuthContext`) is hand-built in React Native and does NOT inherit the web SPA's login UI. So features on the web login (self-signup, theme, plan badges) must be re-added natively too — the native screen has its own dark-neon theme (tokens in `constants/colors.ts`, dark-only) and its own signup mode posting to `POST /api/signup` ({success, token, user}).

**Preview limitation:** the app-preview screenshot / canvas iframe for this Expo artifact renders the WEB SPA (has "Manter conectado" checkbox + Gratuito/Standard/Pro badges), NOT the native RN screens. You CANNOT visually verify native login/signup changes via screenshot — they only render on a real device (Expo Go). Rely on typecheck + code review for native screens.

**Appearance diagnostic:** complaints like "no celular o app está maior que a tela" / overflow / not responsive are almost always **stale prod web** (old non-responsive `index.html`), NOT a mobile bug. The SPA already has mobile breakpoints (sidebar → off-canvas hamburger at ≤768px, grids collapse). Verify current dev SPA at ~390px viewport; if it renders fine, the fix is redeploy the web zip — no separate mobile/EAS build needed. Same root cause family as other "prod runs old code" issues (HubSpot status endpoint, Pro-plan schema drift).
