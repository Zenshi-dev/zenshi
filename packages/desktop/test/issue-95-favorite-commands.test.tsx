import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import {
  Composer,
  DEFAULT_SLASH_COMMANDS,
  FAVORITE_COMMANDS_STORAGE_KEY,
  loadFavoriteCommands,
  normalizeFavoriteCommands,
  saveFavoriteCommands,
  toggleFavoriteCommand,
} from "../src/renderer/components/composer/Composer.js";
import {
  EN_US_MESSAGES,
  I18nProvider,
  preloadExtraLocales,
  translateMessage,
  ZH_CN_MESSAGES,
} from "../src/renderer/lib/i18n.js";
import {
  EXTRA_LOCALE_MESSAGES,
  SUPPORTED_LOCALES,
} from "../src/renderer/lib/locales-30.js";

const FAVORITE_KEYS = [
  "composer.favorites.title",
  "composer.favorites.empty",
  "composer.favorites.manage",
  "composer.favorites.done",
  "composer.favorites.pin",
  "composer.favorites.unpin",
] as const;

const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");

function installMockLocalStorage(initial?: Record<string, string>) {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  const localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: { localStorage },
  });
  return { store, localStorage };
}

afterEach(() => {
  if (originalWindowDescriptor) {
    Object.defineProperty(globalThis, "window", originalWindowDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "window");
  }
});

function renderComposer(mode: "zh-CN" | "en-US"): string {
  return renderToStaticMarkup(
    createElement(
      I18nProvider,
      { mode },
      createElement(Composer, {
        session: null,
        sessions: [],
        terminals: [],
        conversationWidth: "760px",
        draftText: "",
        attachments: [],
        slashCommands: DEFAULT_SLASH_COMMANDS,
        contextCandidates: [],
        routingGroups: [
          {
            id: "smart-auto",
            label: "Smart Auto",
            strategy: "smart",
            endpointIds: [],
          },
        ],
        activeGroupId: "smart-auto",
        reasoningEffort: "medium",
        isStreaming: false,
        midTurnMode: "steer",
        onDraftChange: () => {},
        onAttachmentsChange: () => {},
        onMidTurnModeChange: () => {},
        onQueryMentions: () => {},
        onSubmit: () => {},
        onAbort: () => {},
        onChangeGroup: () => {},
        onChangeReasoningEffort: () => {},
        onOpenRoutingSettings: () => {},
      }),
    ),
  );
}

describe("Issue #95 — favorite slash commands integrated inside + menu", () => {
  it("removes standalone composer-favorites-button from beside the model picker", () => {
    const zhHtml = renderComposer("zh-CN");
    expect(zhHtml).not.toContain('data-testid="composer-favorites-button"');
    expect(zhHtml).not.toContain('data-testid="composer-favorites-popover"');
    expect(zhHtml).toContain('data-testid="add-context-button"');
    expect(zhHtml).toContain('data-testid="model-selector-trigger"');
    expect(zhHtml).toContain("focus-visible:ring-2");

    const enHtml = renderComposer("en-US");
    expect(enHtml).not.toContain('data-testid="composer-favorites-button"');
    expect(enHtml).not.toContain('data-testid="composer-favorites-popover"');
    expect(enHtml).toContain('data-testid="add-context-button"');
  });

  it("integrates favorites submenu into the + menu with star pins and no checkboxes", () => {
    const composerPath = resolve(
      __dirname,
      "../src/renderer/components/composer/Composer.tsx",
    );
    const source = readFileSync(composerPath, "utf8");

    expect(source).toContain('data-testid="composer-plus-favorites-trigger"');
    expect(source).toContain('data-testid="composer-favorites-back"');
    expect(source).toContain('data-testid="composer-favorites-view"');
    expect(source).not.toContain('data-testid="composer-favorites-button"');
    expect(source).not.toContain('role="checkbox"');
    expect(source).not.toContain('type="checkbox"');
    expect(source).not.toContain("CheckSquare");
    expect(source).toContain("rounded-xl border border-zenshi-border-strong bg-zenshi-card p-1.5");
    expect(source).toContain("aria-pressed={true}");
    expect(source).toContain("aria-pressed={false}");
    expect(source).toContain("Star");
  });

  it("loads, saves, dedupes, and toggles favorite commands safely with localStorage", () => {
    expect(loadFavoriteCommands()).toEqual([]);

    expect(
      normalizeFavoriteCommands([
        " /plan ",
        "/goal",
        "/plan",
        "invalid",
        "/",
        42,
        null,
        "/review",
      ]),
    ).toEqual(["/plan", "/goal", "/review"]);

    const { store } = installMockLocalStorage();
    saveFavoriteCommands(["/plan", "/goal", "/plan", "bad"]);
    expect(store.get(FAVORITE_COMMANDS_STORAGE_KEY)).toBe(
      JSON.stringify(["/plan", "/goal"]),
    );
    expect(loadFavoriteCommands()).toEqual(["/plan", "/goal"]);

    const added = toggleFavoriteCommand(["/plan", "/goal"], "/review");
    expect(added).toEqual(["/plan", "/goal", "/review"]);
    expect(toggleFavoriteCommand(added, "/goal")).toEqual(["/plan", "/review"]);

    // Survives corrupt JSON and non-array payloads
    store.set(FAVORITE_COMMANDS_STORAGE_KEY, "{not-valid-json");
    expect(loadFavoriteCommands()).toEqual([]);
    store.set(FAVORITE_COMMANDS_STORAGE_KEY, JSON.stringify({ a: "/plan" }));
    expect(loadFavoriteCommands()).toEqual([]);
  });

  it("has complete 30-locale i18n parity for composer.favorites.* keys", async () => {
    await preloadExtraLocales();
    expect(SUPPORTED_LOCALES).toHaveLength(30);
    for (const key of FAVORITE_KEYS) {
      expect(EN_US_MESSAGES[key]).toBeTruthy();
      expect(ZH_CN_MESSAGES[key]).toBeTruthy();
      for (const opt of SUPPORTED_LOCALES) {
        if (opt.code === "en-US" || opt.code === "zh-CN") continue;
        const dict = EXTRA_LOCALE_MESSAGES[opt.code];
        expect(dict, `missing locale dict for ${opt.code}`).toBeDefined();
        expect(dict?.[key], `missing ${key} in ${opt.code}`).toBeTruthy();
      }
    }

    expect(translateMessage("zh-CN", "composer.favorites.title")).toBe("常用命令与模式");
    expect(translateMessage("zh-CN", "composer.favorites.empty")).toBe("点击星标固定常用 / 命令");
    expect(translateMessage("zh-TW", "composer.favorites.title")).toBe("常用指令與模式");
    expect(translateMessage("zh-TW", "composer.favorites.empty")).toBe("點擊星號固定常用 / 指令");
    expect(translateMessage("en-US", "composer.favorites.title")).toBe("Favorite commands");
  });
});
