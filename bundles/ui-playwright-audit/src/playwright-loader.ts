import type { PageDriver, RunRuntimeUiAuditOptions, RuntimeAuditReport } from "./types.js";
import { runRuntimeUiAudit } from "./runner.js";

export const PLAYWRIGHT_INSTALL_COMMAND = "pnpm add -D playwright";

export interface PlaywrightBrowserContextLike {
  newPage(): Promise<PageDriver>;
  close(): Promise<void>;
}

export interface PlaywrightBrowserLike {
  newContext(options?: { readonly deviceScaleFactor?: number }): Promise<PlaywrightBrowserContextLike>;
  newPage?(): Promise<PageDriver>;
  close(): Promise<void>;
}

export interface PlaywrightBrowserTypeLike {
  launch(options?: { readonly headless?: boolean }): Promise<PlaywrightBrowserLike>;
}

export interface PlaywrightModuleLike {
  readonly chromium: PlaywrightBrowserTypeLike;
  readonly firefox?: PlaywrightBrowserTypeLike;
  readonly webkit?: PlaywrightBrowserTypeLike;
}

export type PlaywrightBrowserEngine = "chromium" | "firefox" | "webkit";

export type LoadPlaywrightResult =
  | {
      readonly available: true;
      readonly playwright: PlaywrightModuleLike;
    }
  | {
      readonly available: false;
      readonly reason: string;
      readonly installCommand: string;
      readonly cause?: unknown;
    };

export interface LoadPlaywrightOptions {
  /** Override dynamic import specifier (primarily for deterministic testing). */
  readonly moduleSpecifier?: string;
  /** Custom dynamic importer injection for tests without installing Playwright. */
  readonly importer?: (specifier: string) => Promise<unknown>;
}

export class PlaywrightNotInstalledError extends Error {
  public readonly code = "PLAYWRIGHT_NOT_INSTALLED" as const;
  public readonly installCommand: string;

  public constructor(reason: string, installCommand = PLAYWRIGHT_INSTALL_COMMAND) {
    super(reason);
    this.name = "PlaywrightNotInstalledError";
    this.installCommand = installCommand;
  }
}

function isPlaywrightModuleLike(candidate: unknown): candidate is PlaywrightModuleLike {
  if (typeof candidate !== "object" || candidate === null) return false;
  const record = candidate as Record<string, unknown>;
  const chromium = record["chromium"];
  if (typeof chromium !== "object" || chromium === null) return false;
  return typeof (chromium as Record<string, unknown>)["launch"] === "function";
}

function unwrapPlaywrightExport(mod: unknown): PlaywrightModuleLike | null {
  if (isPlaywrightModuleLike(mod)) return mod;
  if (typeof mod === "object" && mod !== null && "default" in mod) {
    const def = (mod as Record<string, unknown>)["default"];
    if (isPlaywrightModuleLike(def)) return def;
  }
  return null;
}

/**
 * Lazily load the optional `playwright` peer dependency with zero import cost
 * when not invoked and an actionable install diagnostic when missing.
 */
export async function loadOptionalPlaywright(
  options?: LoadPlaywrightOptions,
): Promise<LoadPlaywrightResult> {
  const specifier = options?.moduleSpecifier ?? "playwright";
  const doImport =
    options?.importer ??
    ((target: string): Promise<unknown> => import(target));

  try {
    const loaded = await doImport(specifier);
    const playwright = unwrapPlaywrightExport(loaded);
    if (!playwright) {
      return {
        available: false,
        installCommand: PLAYWRIGHT_INSTALL_COMMAND,
        reason:
          `Module "${specifier}" loaded but did not expose a valid Playwright browser launcher. ` +
          `Install Playwright with: ${PLAYWRIGHT_INSTALL_COMMAND}`,
      };
    }
    return {
      available: true,
      playwright,
    };
  } catch (err) {
    return {
      available: false,
      installCommand: PLAYWRIGHT_INSTALL_COMMAND,
      reason:
        `Optional peer dependency "playwright" is not installed locally. ` +
        `Run "${PLAYWRIGHT_INSTALL_COMMAND}" (followed by "npx playwright install chromium") to enable live browser UI audits.`,
      cause: err,
    };
  }
}

/**
 * Load optional Playwright or throw `PlaywrightNotInstalledError` with an
 * actionable `pnpm add -D playwright` instruction.
 */
export async function requireOptionalPlaywright(
  options?: LoadPlaywrightOptions,
): Promise<PlaywrightModuleLike> {
  const result = await loadOptionalPlaywright(options);
  if (!result.available) {
    throw new PlaywrightNotInstalledError(result.reason, result.installCommand);
  }
  return result.playwright;
}

export interface LivePlaywrightAuditOptions
  extends Omit<RunRuntimeUiAuditOptions, "page"> {
  readonly url: string;
  readonly browserEngine?: PlaywrightBrowserEngine;
  readonly headless?: boolean;
  readonly loaderOptions?: LoadPlaywrightOptions;
}

/**
 * Convenience helper that lazily loads Playwright, launches a headless browser,
 * runs the 3-viewport `runRuntimeUiAudit`, and guarantees cleanup in `finally`.
 */
export async function runLivePlaywrightAudit(
  options: LivePlaywrightAuditOptions,
): Promise<RuntimeAuditReport> {
  const playwright = await requireOptionalPlaywright(options.loaderOptions);
  const engine = options.browserEngine ?? "chromium";
  const launcher = playwright[engine];
  if (!launcher) {
    throw new Error(`Playwright browser engine "${engine}" is not available in the loaded module.`);
  }

  const browser = await launcher.launch({ headless: options.headless ?? true });
  try {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      return await runRuntimeUiAudit({
        ...options,
        page,
      });
    } finally {
      await context.close();
    }
  } finally {
    await browser.close();
  }
}
