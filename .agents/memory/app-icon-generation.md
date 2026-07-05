---
name: App icon / logo generation
description: How the B2B App logo mark is defined once and rasterized to every icon PNG.
---
The brand mark (ascending bars + 3D upward-right arrow, white on blue gradient
#0f2557→#1d4ed8→#3b82f6) is defined as inline SVG in `artifacts/api-server/public/index.html`
in TWO places: login (~line 172) and sidebar (~line 222). The mark lives in a 0..32 viewBox.

**Why:** a single source shape keeps web SVG and all raster icons visually identical.

**How to apply:** to change the logo, edit both inline SVGs, then regenerate every PNG with
`node .local/gen-icons.mjs` (uses `sharp`, installed as a root devDep). That script rebuilds:
`public/{icon-192,icon-512,logo,icon-maskable-512,apple-touch-icon}.png` and
`artifacts/mobile/assets/images/icon.png`. Rounded "any" icons use rx=112; maskable + apple +
mobile are full-bleed (opaque) for iOS. Then rebuild the deploy zip.

- `public/logo.png` doubles as the WhatsApp branding image (sent as an image above messages in
  integrations.ts LOGO_PATH), so keep it a clean square icon.
- The mobile home-screen icon (icon.png) only changes with a fresh EAS build; the in-app CRM
  logo updates via the web deploy (WebView loads b2bapp.com.br).
