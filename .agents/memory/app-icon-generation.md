---
name: App icon / logo generation
description: How the Joe brand mark (neural brain) is composited once and rasterized to every icon PNG.
---
The brand mark is a futuristic neural-brain illustration (cyan→magenta, on a dark
gradient #0a0b1a→#141a3f→#1c2f6e). The source brain art is a background-removed PNG
at `.local/logo-work/brain-nobg.png`; the generator `.local/gen-logo.mjs` (uses
`sharp`, root devDep) composites it onto the dark gradient and writes every raster.

**Why:** one source shape + one generator keeps the login/sidebar logo and all raster
icons visually identical after any brand change.

**How to apply:** to change the logo, replace/re-crop the brain source, then run
`node .local/gen-logo.mjs`. It rebuilds `public/{joe-logo,icon-192,icon-512,logo,
icon-maskable-512,apple-touch-icon}.png` and `artifacts/mobile/assets/images/icon.png`.
Then bump the `sw.js` cache version and rebuild the deploy zip.

- The "JOE" wordmark in the SPA is CSS text (`.brandmark`), not part of the image —
  it uses the Orbitron Google Font (futuristic look) at weight 800. Change the font
  in the Google Fonts `<link>` + `.brandmark` font-family in index.html.
- `public/logo.png` doubles as the WhatsApp branding image (integrations.ts LOGO_PATH),
  so keep it a clean square icon.
- The mobile home-screen icon (icon.png) only changes with a fresh EAS build; the
  in-app CRM logo updates via the web deploy (WebView loads b2bapp.com.br).
- The old bars/arrow mark + `.local/gen-icons.mjs` are retired — do not use them.
