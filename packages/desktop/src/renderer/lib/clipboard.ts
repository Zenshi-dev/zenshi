/**
 * Reliable cross-platform clipboard writer for Electron + web preview:
 * 1. Electron main-process native `clipboard.writeText` via IPC (immune to sandbox / `file://` origin restrictions).
 * 2. Browser `navigator.clipboard.writeText` fallback.
 * 3. Hidden `<textarea>` + `document.execCommand("copy")` last-resort fallback.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof window !== "undefined") {
    const bridge = (
      window as Window & {
        readonly zenshiBridge?: {
          readonly invoke?: (method: string, params: Record<string, unknown>) => Promise<unknown>;
        };
      }
    ).zenshiBridge;
    if (bridge && typeof bridge.invoke === "function") {
      try {
        await bridge.invoke("clipboard.writeText", { text });
        return true;
      } catch {
        // Fall through to browser clipboard APIs
      }
    }
  }

  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to textarea copy fallback
    }
  }

  if (typeof document !== "undefined" && document.body) {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "true");
      ta.style.position = "fixed";
      ta.style.top = "-9999px";
      ta.style.left = "-9999px";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = typeof document.execCommand === "function" && document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }

  return false;
}
