/**
 * OS-aware keyboard shortcut formatting helpers.
 * Renders native macOS symbols (`⌘`, `⇧`, `⌥`, `⏎`) on macOS/Darwin and
 * `Ctrl+` / `Shift+` / `Alt+` labels on Windows and Linux.
 */

export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as Navigator & {
    readonly userAgentData?: { readonly platform?: string };
  };
  const platform =
    nav.userAgentData?.platform ?? navigator.platform ?? navigator.userAgent ?? "";
  return /mac|darwin/i.test(platform);
}

/**
 * Format a canonical shortcut spec (e.g. `"Mod+K"`, `"Mod+Shift+A"`, `"Mod+,"`,
 * `"Mod+Enter"`, `"Alt+T"`, `"Shift+Tab"`) for the active operating system.
 */
export function formatShortcut(spec: string, mac = isMacPlatform()): string {
  if (!mac) {
    return spec.replace(/\bMod\+/g, "Ctrl+");
  }
  return spec
    .replace(/\bMod\+/g, "⌘")
    .replace(/\bCtrl\+/g, "⌘")
    .replace(/\bShift\+/g, "⇧")
    .replace(/\bAlt\+/g, "⌥")
    .replace(/\bEnter\b/g, "⏎");
}

/**
 * Format a shortcut for Settings table display:
 * - macOS: crisp Apple symbol chord (`⌘K`, `⌘⇧A`, `⌥T`, `⌘⏎`)
 * - Windows / Linux: spaced keycap style (`Ctrl + K`, `Ctrl + Shift + A`)
 */
export function formatShortcutDisplay(spec: string, mac = isMacPlatform()): string {
  if (mac) {
    return formatShortcut(spec, true);
  }
  return spec.replace(/\bMod\+/g, "Ctrl+").replace(/\+/g, " + ");
}

/**
 * Replace inline `Ctrl+<Key>` mentions inside localized copy (e.g. empty editor hint)
 * with native `⌘<Key>` symbols on macOS while preserving Windows/Linux text.
 */
export function adaptShortcutCopy(text: string, mac = isMacPlatform()): string {
  if (!mac) return text;
  return text.replace(
    /\bCtrl\+([A-Za-z0-9,./=+-]+)\b/g,
    (_m, key: string) => `⌘${key}`,
  );
}
