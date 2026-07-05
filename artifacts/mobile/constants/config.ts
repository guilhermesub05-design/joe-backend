/**
 * Central configuration for the B2B App mobile wrapper.
 *
 * The mobile app is a native shell around the existing B2B App web platform.
 * It logs in natively and then loads the site inside a WebView.
 *
 * SITE_URL resolution order:
 *  1. EXPO_PUBLIC_SITE_URL (explicit override, always wins)
 *  2. In development, the Replit dev domain (EXPO_PUBLIC_DOMAIN) so the app
 *     talks to the live dev server (which has the token handoff + push routes).
 *  3. Production default: the real B2B App domain.
 */

const PRODUCTION_SITE = "https://b2bapp.com.br";

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function resolveSiteUrl(): string {
  const override = process.env.EXPO_PUBLIC_SITE_URL?.trim();
  if (override) return stripTrailingSlash(override);

  const devDomain = process.env.EXPO_PUBLIC_DOMAIN?.trim();
  if (__DEV__ && devDomain) return stripTrailingSlash(`https://${devDomain}`);

  return PRODUCTION_SITE;
}

export const SITE_URL = resolveSiteUrl();
export const API_URL = `${SITE_URL}/api`;
export const APP_NAME = "B2B App";
