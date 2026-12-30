import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
const mockViewClose = vi.fn();
vi.mock("electron", () => ({
  WebContentsView: class MockWebContentsView {
    setBounds = vi.fn();
    webContents = {
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
      loadURL: vi.fn().mockResolvedValue(undefined),
      isDestroyed: () => false,
      close: mockViewClose,
      executeJavaScript: vi.fn().mockResolvedValue(undefined),
    };
  },
}));

import { attachStartupLoadingOverlay } from "../src/main/loading-overlay.js";
import { WorkspaceService } from "../src/main/workspace-service.js";
import type { DesktopSettings } from "../src/shared/contracts.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Ignore cleanup race on Windows
    }
  }
});

describe("v0.1.1 tester regressions (#1-#7)", () => {
  it("never throws TypeError 'Object has been destroyed' when BrowserWindow closes (#7)", () => {
    const winEmitter = new EventEmitter();
    const wcEmitter = new EventEmitter();
    let windowClosed = false;
    let wcDestroyed = false;

    const fakeWebContents = Object.assign(wcEmitter, {
      isDestroyed: () => wcDestroyed,
      off: wcEmitter.off.bind(wcEmitter),
      once: wcEmitter.once.bind(wcEmitter),
    });

    const fakeWin = Object.assign(winEmitter, {
      isDestroyed: () => windowClosed,
      getContentSize: () => [1280, 800],
      contentView: {
        addChildView: vi.fn(),
        removeChildView: vi.fn(),
      },
      get webContents() {
        if (windowClosed) {
          throw new TypeError("Object has been destroyed");
        }
        return fakeWebContents;
      },
    });

    mockViewClose.mockClear();
    attachStartupLoadingOverlay(fakeWin as never, {
      foregroundHex: "#ffffff",
      backgroundHex: "#111111",
      maskDataUrl: "data:image/png;base64,iVBORw0KGgo=",
      minDisplayMs: 0,
    });

    windowClosed = true;
    wcDestroyed = true;
    expect(() => {
      winEmitter.emit("closed");
    }).not.toThrow();
    expect(mockViewClose).toHaveBeenCalledTimes(1);
  });

  it("preserves real API keys across settings.update with masked routing (#6)", () => {
    const dir = makeTempDir("zenshi-v011-keys-");
    const ws = new WorkspaceService({ dataDir: dir });

    ws.updateRoutingConfig({
      ...ws.getSettings().routing,
      endpoints: [
        {
          id: "ep-king-1",
          label: "king gpt1",
          providerLabel: "king gpt1",
          dialect: "openai-responses",
          baseUrl: "https://ai.chatflowsai.com/v1",
          model: "gpt-6.3-astra",
          apiKey: "sk-real-primary-key-38c6",
          hasApiKey: true,
          tier: "flagship",
          billing: "payg",
          priority: 1,
          weight: 30,
          enabled: true,
          health: "healthy",
          contextWindow: 1_050_000,
        },
      ],
    });

    // Simulate renderer calling settings.update with masked public settings
    const pub = ws.getPublicSettings();
    expect(pub.routing.endpoints[0]?.hasApiKey).toBe(true);
    expect(pub.routing.endpoints[0]?.apiKey).toContain("••••");
    ws.updateSettings({ routing: pub.routing });

    // Real key must remain intact inside WorkspaceService
    const afterUpdate = ws.getSettings();
    expect(afterUpdate.routing.endpoints[0]?.apiKey).toBe("sk-real-primary-key-38c6");
    expect(afterUpdate.routing.endpoints[0]?.hasApiKey).toBe(true);
  });

  it("consolidates legacy duplicate model rows, keeps all keys & custom name, and supports primary/disable/remove (#2,#3,#4,#5,#6)", () => {
    const dir = makeTempDir("zenshi-v011-consolidate-");
    const settingsPath = path.join(dir, "settings.json");

    const legacy: DesktopSettings = {
      schemaVersion: 1,
      routing: {
        activeGroupId: "model/ep-dup-2",
        endpoints: [
          {
            id: "ep-dup-1",
            label: "king gpt1",
            dialect: "openai-responses",
            baseUrl: "https://ai.chatflowsai.com/v1",
            model: "gpt-6.3-astra",
            apiKey: "sk-key-one-aaaa-1111",
            hasApiKey: true,
            tier: "flagship",
            billing: "payg",
            priority: 1,
            weight: 30,
            enabled: true,
            health: "healthy",
          },
          {
            id: "ep-dup-2",
            label: "gpt-6.3-astra",
            dialect: "openai-responses",
            baseUrl: "https://ai.chatflowsai.com/v1",
            model: "gpt-6.3-astra",
            apiKey: "sk-key-two-bbbb-2222",
            hasApiKey: true,
            tier: "flagship",
            billing: "payg",
            priority: 2,
            weight: 30,
            enabled: true,
            health: "healthy",
          },
          {
            id: "ep-dup-3",
            label: "gpt-6.3-astra",
            dialect: "openai-responses",
            baseUrl: "https://ai.chatflowsai.com/v1",
            model: "gpt-6.3-astra",
            hasApiKey: true, // Legacy lying flag with NO real key!
            tier: "flagship",
            billing: "payg",
            priority: 3,
            weight: 30,
            enabled: true,
            health: "healthy",
          },
        ],
        groups: [
          {
            id: "group/smart-default",
            label: "Smart Auto-Router",
            strategy: "smart",
            endpointIds: ["ep-dup-1", "ep-dup-2", "ep-dup-3"],
          },
        ],
      },
      execution: {
        policy: "proceed-in-sandbox",
        nonWorkspaceFileAccess: "ask",
        internetPolicy: "allow",
        commandAllowlist: [],
        commandDenylist: [],
      },
      appearance: {
        theme: "dark",
        locale: "zh-CN",
        zoomLevel: 0,
        conversationWidth: "920px",
        reducedMotion: false,
      },
      pluginsRegistry: {
        marketplaceUrl: "",
        localPluginDirs: [],
      },
      projectOverrides: {},
    };
    fs.writeFileSync(settingsPath, JSON.stringify(legacy, null, 2), "utf8");

    const ws = new WorkspaceService({ dataDir: dir });
    const loaded = ws.getSettings();
    expect(loaded.routing.endpoints).toHaveLength(1);
    const ep = loaded.routing.endpoints[0]!;
    expect(ep.id).toBe("ep-dup-1");
    expect(ep.providerLabel).toBe("king gpt1");
    expect(ep.apiKeys).toEqual(["sk-key-one-aaaa-1111", "sk-key-two-bbbb-2222"]);
    expect(ep.apiKeyEntries).toHaveLength(2);
    expect(ep.hasApiKey).toBe(true);
    expect(loaded.routing.activeGroupId).toBe("model/ep-dup-1");

    // Public settings mask keys & expose safe copyKeys helper
    const pub = ws.getPublicSettings();
    const pubEp = pub.routing.endpoints[0]!;
    expect(pubEp.apiKeyEntries?.[0]?.key).toContain("••••");
    expect(
      ws.getEndpointKeysForCopy({
        dialect: "openai-responses",
        baseUrl: "https://ai.chatflowsai.com/v1",
        all: true,
      }),
    ).toEqual(["sk-key-one-aaaa-1111", "sk-key-two-bbbb-2222"]);

    // Pin 2nd key as primary, add note, update contextWindow to 200_000
    const nextEntries = pubEp.apiKeyEntries!.map((item, idx) => ({
      ...item,
      isPrimary: idx === 1,
      ...(idx === 1 ? { note: "main quota" } : {}),
    }));
    ws.updateRoutingConfig({
      ...pub.routing,
      endpoints: [
        {
          ...pubEp,
          apiKeyEntries: nextEntries,
          contextWindow: 200_000,
        },
      ],
    });

    const updated = ws.getSettings().routing.endpoints[0]!;
    expect(updated.apiKey).toBe("sk-key-two-bbbb-2222");
    expect(updated.apiKeys).toEqual(["sk-key-two-bbbb-2222", "sk-key-one-aaaa-1111"]);
    expect(updated.apiKeyEntries?.find((k) => k.isPrimary)?.note).toBe("main quota");
    expect(updated.contextWindow).toBe(200_000);

    // Removing all keys flips hasApiKey to false honestly (never lies!)
    ws.updateRoutingConfig({
      ...ws.getPublicSettings().routing,
      endpoints: [
        {
          ...ws.getPublicSettings().routing.endpoints[0]!,
          apiKeyEntries: [],
          hasApiKey: true, // Even if UI sends stale true, backend computes false!
        },
      ],
    });
    expect(ws.getSettings().routing.endpoints[0]?.hasApiKey).toBe(false);
    expect(ws.getPublicSettings().routing.endpoints[0]?.hasApiKey).toBe(false);
    expect(ws.getSettings().routing.endpoints[0]?.apiKey).toBeUndefined();
  });

  it("shares existing provider key pool when adding a new model under the same URL (#6)", () => {
    const dir = makeTempDir("zenshi-v011-newmodel-");
    const ws = new WorkspaceService({ dataDir: dir });

    ws.updateRoutingConfig({
      ...ws.getSettings().routing,
      endpoints: [
        {
          id: "ep-base",
          label: "king gpt1",
          providerLabel: "king gpt1",
          dialect: "openai-responses",
          baseUrl: "https://ai.chatflowsai.com/v1",
          model: "gpt-6.3-astra",
          apiKey: "sk-shared-secret-9999",
          hasApiKey: true,
          tier: "flagship",
          billing: "payg",
          priority: 1,
          weight: 30,
          enabled: true,
          health: "healthy",
        },
      ],
    });

    const pub = ws.getPublicSettings();
    const donor = pub.routing.endpoints[0]!;
    ws.updateRoutingConfig({
      ...pub.routing,
      endpoints: [
        donor,
        {
          id: "ep-second-model",
          label: "gpt-5.4",
          dialect: "openai-responses",
          baseUrl: "https://ai.chatflowsai.com/v1",
          model: "gpt-5.4",
          apiKeyEntries: donor.apiKeyEntries,
          hasApiKey: true,
          tier: "flagship",
          billing: "payg",
          priority: 2,
          weight: 30,
          enabled: true,
          health: "healthy",
        },
      ],
    });

    const eps = ws.getSettings().routing.endpoints;
    expect(eps).toHaveLength(2);
    expect(eps[1]?.apiKey).toBe("sk-shared-secret-9999");
    expect(eps[1]?.providerLabel).toBe("king gpt1");
    expect(eps[1]?.hasApiKey).toBe(true);
  });
});
