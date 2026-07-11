/**
 * Semantic design tokens for the mobile app.
 *
 * These tokens mirror the naming conventions used in web artifacts (index.css)
 * so that multi-artifact projects share a cohesive visual identity.
 *
 * Replace the placeholder values below with values that match the project's
 * brand. If a sibling web artifact exists, read its index.css and convert the
 * HSL values to hex so both artifacts use the same palette.
 *
 * To add dark mode, add a `dark` key with the same token names.
 * The useColors() hook will automatically pick it up.
 */

// Dark neon brand (matches the Joe web SPA): near-black surfaces with a
// cyan (#00e5ff) primary. The app is dark-only, so both `light` and `dark`
// resolve to the same palette (keeps useColors() working in either scheme).
const palette = {
  // Legacy aliases (kept for backward compatibility)
  text: "#ededed",
  tint: "#00e5ff",

  // Core surfaces
  background: "#000000",
  foreground: "#ededed",

  // Cards / elevated surfaces
  card: "#121212",
  cardForeground: "#ededed",

  // Primary action color (buttons, links, active states)
  primary: "#00e5ff",
  primaryForeground: "#001014",

  // Secondary / less-emphasis interactive surfaces
  secondary: "#1a1a1a",
  secondaryForeground: "#ededed",

  // Muted / subdued elements (dividers, timestamps, placeholders)
  muted: "#1a1a1a",
  mutedForeground: "#8a8a8a",

  // Accent highlights (badges, selected items, focus rings)
  accent: "#121212",
  accentForeground: "#00e5ff",

  // Destructive actions (delete, error states)
  destructive: "#ff5a72",
  destructiveForeground: "#ffffff",

  // Borders and input outlines
  border: "#1f1f1f",
  input: "#1f1f1f",
};

const colors = {
  light: palette,
  dark: palette,

  // Border radius (in px). Sync from the sibling web artifact's --radius
  // CSS variable. This value applies to cards, buttons, inputs, and modals.
  radius: 12,
};

export default colors;
