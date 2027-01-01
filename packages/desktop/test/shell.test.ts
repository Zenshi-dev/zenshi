import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_WINDOW_HEIGHT,
  DEFAULT_WINDOW_WIDTH,
  DESKTOP_IPC_CHANNELS,
  MAX_PLUGIN_VIEW_DOCUMENT_BYTES,
  MIN_VISIBLE_PX,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  PLUGIN_VIEW_PARTITION_PREFIX,
  UNATTACHED_VIEW_TTL_MS,
  type DesktopEvent,
  type PluginViewBounds,
} from "../src/shared/contracts.js";
import { DesktopIpcBus, validateSenderFrameUrl } from "../src/main/ipc-bus.js";
import {
  PluginViewHostError,
  PluginViewHostManager,
  sanitizePluginPartition,
  type PluginViewAdapterFactory,
} from "../src/main/plugin-views.js";
import {
  encodeJsonRpcRequest,
  JsonRpcLineBuffer,
  parseJsonRpcFrame,
  SidecarSupervisor,
} from "../src/main/sidecar.js";
import {
  clampWindowBoundsToDisplays,
  computeCascadeBounds,
  loadWindowState,
  saveWindowState,
  stepZoomLevel,
  type DisplayWorkArea,
} from "../src/main/window-state.js";
import {
  createDefaultSettings,
  mergeProjectSettings,
  WorkspaceService,
} from "../src/main/workspace-service.js";
import { createDesktopClient } from "../src/renderer/lib/client.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.useRealTimers();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("window-state: multi-monitor 64px clamping, cascade & persistence", () => {
  const displays: readonly DisplayWorkArea[] = [
    { x: 0, y: 0, width: 1920, height: 1040 },
    { x: 1920, y: 0, width: 1920, height: 1040 },
  ];

  it("centers default 1400x900 window when coordinates are absent and enforces 500x400 min", () => {
    const centered = clampWindowBoundsToDisplays({}, displays);
    expect(centered.width).toBe(DEFAULT_WINDOW_WIDTH);
    expect(centered.height).toBe(DEFAULT_WINDOW_HEIGHT);
    expect(centered.x).toBe(260);
    expect(centered.y).toBe(70);

    const tooSmall = clampWindowBoundsToDisplays({ width: 200, height: 150 }, displays);
    expect(tooSmall.width).toBe(MIN_WINDOW_WIDTH);
    expect(tooSmall.height).toBe(MIN_WINDOW_HEIGHT);
  });

  it("clamps off-screen windows so at least MIN_VISIBLE_PX (64px) remains reachable", () => {
    // Disconnected monitor far to the right
    const farRight = clampWindowBoundsToDisplays(
      { x: 6000, y: 200, width: 1400, height: 900 },
      [displays[0]!],
    );
    expect(farRight.x).toBeLessThanOrEqual(1920 - MIN_VISIBLE_PX);
    expect(farRight.x + farRight.width).toBeGreaterThanOrEqual(MIN_VISIBLE_PX);
    expect(farRight.y).toBeGreaterThanOrEqual(0);

    // Off top and far left
    const farTopLeft = clampWindowBoundsToDisplays(
      { x: -3000, y: -400, width: 1000, height: 700 },
      [displays[0]!],
    );
    expect(farTopLeft.x + farTopLeft.width).toBeGreaterThanOrEqual(MIN_VISIBLE_PX);
    expect(farTopLeft.y).toBe(0);

    // Valid position on secondary display is preserved
    const secondMonitor = clampWindowBoundsToDisplays(
      { x: 2000, y: 100, width: 1200, height: 800 },
      displays,
    );
    expect(secondMonitor).toEqual({ x: 2000, y: 100, width: 1200, height: 800 });
  });

  it("cascades bounds and persists state + 0.5 zoom steps atomically to disk", () => {
    const dir = makeTempDir("zenshi-winstate-");
    const filePath = path.join(dir, "window-state.json");

    const base = { x: 100, y: 80, width: 1400, height: 900 };
    const cascaded = computeCascadeBounds(base, displays);
    expect(cascaded.x).toBe(128);
    expect(cascaded.y).toBe(108);

    const z1 = stepZoomLevel(0, "in");
    expect(z1).toBe(0.5);
    const z2 = stepZoomLevel(z1, "out");
    expect(z2).toBe(0);

    saveWindowState(filePath, {
      x: 150,
      y: 90,
      width: 1440,
      height: 920,
      isMaximized: false,
      isFullScreen: false,
      zoomLevel: 1.5,
      theme: "dark",
    });

    const reloaded = loadWindowState(filePath);
    expect(reloaded).toEqual({
      x: 150,
      y: 90,
      width: 1440,
      height: 920,
      isMaximized: false,
      isFullScreen: false,
      zoomLevel: 1.5,
      theme: "dark",
    });
  });
});

describe("ipc-bus: single-bus routing & senderFrame origin validation", () => {
  it("accepts file:// and local loopback dev origins while blocking web and plugin-view origins", () => {
    expect(validateSenderFrameUrl("file:///D:/Zenshi/packages/desktop/out/renderer/index.html").allowed).toBe(true);
    expect(validateSenderFrameUrl("http://127.0.0.1:5173/index.html?hostTheme=dark").allowed).toBe(true);
    expect(validateSenderFrameUrl("http://localhost:5173/").allowed).toBe(true);

    expect(validateSenderFrameUrl("https://evil.example/exploit").allowed).toBe(false);
    expect(validateSenderFrameUrl("data:text/html,<script>alert(1)</script>").allowed).toBe(false);
    expect(validateSenderFrameUrl("zenshi-view://a-plugin1/index.html").allowed).toBe(false);
    expect(validateSenderFrameUrl(undefined).allowed).toBe(false);
  });

  it("routes typed RPC calls, rejects unauthorized senders, and broadcasts on single zenshi:event channel", async () => {
    const bus = new DesktopIpcBus({
      handlers: {
        "tasks.list": () => [],
      },
      windowHandler: (req) => ({ ok: true, isMaximized: req.action === "maximize" }),
    });

    const forbidden = await bus.handleRpcInvoke("https://untrusted.example/", {
      method: "tasks.list",
      params: {},
    });
    expect(forbidden.ok).toBe(false);
    if (!forbidden.ok) expect(forbidden.code).toBe("FORBIDDEN_ORIGIN");

    const okRes = await bus.handleRpcInvoke("http://127.0.0.1:5173/", {
      method: "tasks.list",
      params: {},
    });
    expect(okRes).toEqual({ ok: true, data: [] });

    const missing = await bus.handleRpcInvoke("file:///app/index.html", {
      method: "nonexistent.method",
      params: {},
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.code).toBe("METHOD_NOT_FOUND");

    const winRes = await bus.handleWindowInvoke("file:///app/index.html", { action: "maximize" });
    expect(winRes).toEqual({ ok: true, isMaximized: true });

    const received: { channel: string; event: DesktopEvent }[] = [];
    bus.attachSink({
      send: (channel, event) => received.push({ channel, event }),
      isDestroyed: () => false,
    });
    bus.broadcast({
      type: "route:dispatch",
      payload: {
        reqId: "req-1",
        groupId: "group/smart-default",
        strategy: "smart",
        timestamp: 1234,
      },
    });
    expect(received).toHaveLength(1);
    expect(received[0]?.channel).toBe(DESKTOP_IPC_CHANNELS.EVENT);
    expect(received[0]?.event.type).toBe("route:dispatch");
  });
});

describe("plugin-views: 16 MiB cap, 60s TTL eviction & partition isolation", () => {
  function createMockAdapterFactory() {
    const views = new Map<
      string,
      {
        partition: string;
        attachedBounds: PluginViewBounds | null;
        destroyed: boolean;
        sentToGuest: unknown[];
        triggerGuestMessage: (payload: unknown) => void;
      }
    >();

    const factory: PluginViewAdapterFactory = {
      createView(params) {
        const record = {
          partition: params.partition,
          attachedBounds: null as PluginViewBounds | null,
          destroyed: false,
          sentToGuest: [] as unknown[],
          triggerGuestMessage: params.onGuestMessage,
        };
        views.set(params.viewId, record);

        return {
          viewId: params.viewId,
          partition: params.partition,
          attach(bounds) {
            record.attachedBounds = bounds;
          },
          detach() {
            record.attachedBounds = null;
          },
          postMessage(payload) {
            record.sentToGuest.push(payload);
          },
          destroy() {
            record.destroyed = true;
          },
        };
      },
    };

    return { factory, views };
  }

  it("isolates per-plugin partitions and enforces 16 MiB document byte cap", () => {
    expect(sanitizePluginPartition("Mcp.GitHub")).toBe(`${PLUGIN_VIEW_PARTITION_PREFIX}mcp.github`);
    expect(() => sanitizePluginPartition("../escape")).toThrow(PluginViewHostError);

    const { factory } = createMockAdapterFactory();
    const host = new PluginViewHostManager({ adapterFactory: factory });

    const oversized = "x".repeat(MAX_PLUGIN_VIEW_DOCUMENT_BYTES + 1);
    let caughtCode: string | null = null;
    try {
      host.open({
        viewId: "too-big",
        pluginId: "demo-plugin",
        title: "Oversized",
        html: oversized,
      });
    } catch (err) {
      caughtCode = err instanceof PluginViewHostError ? err.code : null;
    }
    expect(caughtCode).toBe("DOCUMENT_TOO_LARGE");

    const info = host.open({
      viewId: "v1",
      pluginId: "plugin-alpha",
      title: "Alpha View",
      html: "<h1>Hello</h1>",
      bounds: { x: 0, y: 0, width: 400, height: 300 },
    });
    expect(info.partition).toBe("persist:zenshi-view-plugin-alpha");

    const docResp = host.resolveProtocolDocument("zenshi-view://a-v1/index.html");
    expect(docResp.status).toBe(200);
    expect(docResp.body).toBe("<h1>Hello</h1>");
    expect(docResp.headers["Content-Security-Policy"]).toContain("frame-ancestors zenshi-view://h-v1 zenshi-view://a-v1");

    const bridgeResp = host.resolveProtocolDocument("zenshi-view://h-v1/bridge.html");
    expect(bridgeResp.status).toBe(200);
    expect(bridgeResp.body).toContain('sandbox="allow-scripts"');
    expect(bridgeResp.body).toContain("window.zenshiViewHost");
    host.disposeAll();
  });

  it("reclaims unattached views after 60s TTL, cancels TTL on attach, and forwards {send, onMessage}", () => {
    vi.useFakeTimers();
    const { factory, views } = createMockAdapterFactory();
    const receivedFromGuest: unknown[] = [];
    const disposed: { id: string; reason: string }[] = [];

    const host = new PluginViewHostManager({
      adapterFactory: factory,
      onMessage: (ev) => receivedFromGuest.push(ev.payload),
      onViewDisposed: (id, reason) => disposed.push({ id, reason }),
    });

    host.open({
      viewId: "v-ephemeral",
      pluginId: "plugin-beta",
      title: "Ephemeral",
      html: "<p>Transient</p>",
    });

    // Forward messages bidirectionally
    host.send("v-ephemeral", { jsonrpc: "2.0", method: "ping" });
    expect(views.get("v-ephemeral")?.sentToGuest).toEqual([{ jsonrpc: "2.0", method: "ping" }]);
    views.get("v-ephemeral")?.triggerGuestMessage({ kind: "pong" });
    expect(receivedFromGuest).toEqual([{ kind: "pong" }]);

    // Attach before TTL expires -> must NOT be destroyed at 60s
    vi.advanceTimersByTime(UNATTACHED_VIEW_TTL_MS - 1_000);
    host.attach("v-ephemeral", { x: 10, y: 10, width: 320, height: 240 });
    vi.advanceTimersByTime(5_000);
    expect(views.get("v-ephemeral")?.destroyed).toBe(false);

    // Detach -> destroyed strictly after 60s TTL
    host.detach("v-ephemeral");
    vi.advanceTimersByTime(UNATTACHED_VIEW_TTL_MS - 1);
    expect(views.get("v-ephemeral")?.destroyed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(views.get("v-ephemeral")?.destroyed).toBe(true);
    expect(disposed).toEqual([{ id: "v-ephemeral", reason: "ttl-expired" }]);
  });
});

describe("sidecar: JSON-RPC 2.0 framing, notification demux & cleanup", () => {
  it("parses chunked JSON-RPC responses and notifications accurately", () => {
    const buf = new JsonRpcLineBuffer();
    const wire =
      '{"jsonrpc":"2.0","method":"route:dispatch","params":{"reqId":"r1"}}\n' +
      '{"jsonrpc":"2.0","id":7,"result":{"ok":true}}\n';

    const p1 = buf.push(wire.slice(0, 25));
    const p2 = buf.push(wire.slice(25));
    const all = [...p1, ...p2];

    expect(all).toHaveLength(2);
    expect(all[0]).toEqual({
      kind: "notification",
      frame: { jsonrpc: "2.0", method: "route:dispatch", params: { reqId: "r1" } },
    });
    expect(all[1]).toEqual({
      kind: "response",
      frame: { jsonrpc: "2.0", id: 7, result: { ok: true } },
    });

    expect(encodeJsonRpcRequest(3, "session.tree", { sessionId: "s1" })).toBe(
      '{"jsonrpc":"2.0","id":3,"method":"session.tree","params":{"sessionId":"s1"}}\n',
    );
    expect(parseJsonRpcFrame("not-json").kind).toBe("invalid");
  });

  it("correlates requests, demuxes route notifications, and cleans up cleanly on stop()", async () => {
    const dir = makeTempDir("zenshi-sidecar-");
    const fakeBin = path.join(dir, "bin.js");
    fs.writeFileSync(fakeBin, "// stub\n", "utf8");

    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const fakeProc = Object.assign(new EventEmitter(), {
      pid: undefined,
      exitCode: null,
      killed: false,
      stdin,
      stdout,
      stderr,
    }) as unknown as ChildProcess;

    const notifications: { method: string; params: unknown }[] = [];
    const supervisor = new SidecarSupervisor({
      cliBinPath: fakeBin,
      spawnImpl: () => fakeProc,
      onNotification: (method, params) => notifications.push({ method, params }),
    });

    const status = supervisor.start();
    expect(status.state).toBe("ready");

    stdin.on("data", (chunk: Buffer) => {
      const parsed = JSON.parse(chunk.toString("utf8").trim()) as { id: number; method: string };
      stdout.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          method: "route:failover",
          params: { reqId: "r-429", failedNode: "ep-1", nextNode: "ep-2", statusCode: 429 },
        })}\n`,
      );
      stdout.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: parsed.id,
          result: { sessionId: "remote-s1", echoed: parsed.method },
        })}\n`,
      );
    });

    const result = await supervisor.request<{ sessionId: string; echoed: string }>(
      "session.create",
      { cwd: dir },
    );
    expect(result).toEqual({ sessionId: "remote-s1", echoed: "session.create" });
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.method).toBe("route:failover");

    await supervisor.stop();
    expect(supervisor.getStatus().state).toBe("stopped");
  });

  it.each(["stdio", "process-error", "embedded"] as const)(
    "discards late reverse RPC results and errors after %s replacement, even with reused ids",
    async (mode) => {
      const dir = makeTempDir("zenshi-sidecar-restart-");
      const fakeBin = path.join(dir, "bin.js");
      fs.writeFileSync(fakeBin, "// stub\n");
      fs.writeFileSync(path.join(dir, "index.js"), "export function startRpcServer() { return { async stop() {} }; }\n");
      const children: Array<EventEmitter & { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough }> = [];
      const spawnImpl = () => {
        const proc = Object.assign(new EventEmitter(), {
          pid: undefined, exitCode: null, killed: false,
          stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
        });
        children.push(proc);
        return proc as unknown as ChildProcess;
      };
      const pending: Array<{ resolve(value: unknown): void; reject(error: Error): void }> = [];
      const supervisor = new SidecarSupervisor({
        cliBinPath: fakeBin,
        ...(mode === "embedded" ? { preferEmbedded: true } : { spawnImpl }),
        onServerRequest: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
      });
      const streams = async () => {
        if (mode === "embedded") {
          const internal = supervisor as unknown as {
            embeddedBootPromise: Promise<void>;
            embedded: { input: PassThrough; output: PassThrough };
          };
          await internal.embeddedBootPromise;
          expect(supervisor.getStatus().mode).toBe("embedded-app-server");
          return internal.embedded;
        }
        const { stdin, stdout } = children.at(-1)!;
        return { input: stdin, output: stdout };
      };
      try {
        supervisor.start();
        const first = await streams();
        first.output.write(encodeJsonRpcRequest("srv_1", "approval.request"));
        first.output.write(encodeJsonRpcRequest("srv_2", "computer.request"));
        expect(pending).toHaveLength(2);
        if (mode === "process-error") children[0]!.emit("error", new Error("engine lost"));
        await supervisor.restart();
        const second = await streams();
        const responses: unknown[] = [];
        second.input.on("data", (chunk: Buffer) => responses.push(JSON.parse(chunk.toString("utf8"))));
        second.output.write(encodeJsonRpcRequest("srv_1", "approval.request"));
        if (mode !== "embedded") {
          // Old stream events must not enter or invalidate the new transport.
          first.output.write(encodeJsonRpcRequest("srv_3", "computer.request"));
          children[0]!.emit("exit", 1, null);
        }
        pending[0]!.resolve({ decision: "accept" });
        pending[1]!.reject(new Error("old request failed"));
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(supervisor.getStatus().state).toBe("ready");
        expect(pending).toHaveLength(3);
        expect(responses).toEqual([]);
        pending[2]!.resolve({ decision: "decline" });
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(responses).toEqual([{ jsonrpc: "2.0", id: "srv_1", result: { decision: "decline" } }]);
        // An output stream can close before the host sees an exit or starts the next engine.
        second.output.write(encodeJsonRpcRequest("srv_2", "approval.request"));
        second.output.destroy();
        pending[3]!.resolve({ decision: "accept" });
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(responses).toHaveLength(1);
      } finally {
        await supervisor.stop();
      }
    },
  );

  it("enters graceful fallback mode when CLI binary does not exist", () => {
    const supervisor = new SidecarSupervisor({
      cliBinPath: path.join(os.tmpdir(), "nonexistent-zenshi-cli-bin.js"),
    });
    const status = supervisor.start();
    expect(status.state).toBe("fallback");
    expect(status.mode).toBe("in-process-fallback");
  });
});

describe("workspace-service: global + project settings override merge & swarm reader", () => {
  it("merges project-level execution and routing overrides cleanly without mutating global defaults", () => {
    const globalSettings = createDefaultSettings();
    const baseEffective = mergeProjectSettings(globalSettings, "proj-a");
    expect(baseEffective.hasOverride).toBe(false);
    expect(baseEffective.execution.policy).toBe("proceed-in-sandbox");
    expect(baseEffective.activeRoutingGroupId).toBe("group/smart-default");

    const dir = makeTempDir("zenshi-ws-");
    const service = new WorkspaceService({ dataDir: dir, defaultWorkspacePath: dir });

    service.updateProjectOverride({
      projectId: "proj-a",
      execution: { policy: "strict", internetPolicy: "deny" },
      activeRoutingGroupId: "group/free-first",
      reasoningEffort: "high",
    });

    const effectiveA = service.getEffectiveProjectSettings("proj-a");
    expect(effectiveA.hasOverride).toBe(true);
    expect(effectiveA.execution.policy).toBe("strict");
    expect(effectiveA.execution.internetPolicy).toBe("deny");
    expect(effectiveA.execution.nonWorkspaceFileAccess).toBe("ask"); // inherited from global
    expect(effectiveA.activeRoutingGroupId).toBe("group/free-first");
    expect(effectiveA.reasoningEffort).toBe("high");

    // Global settings remain untouched
    expect(service.getSettings().execution.policy).toBe("proceed-in-sandbox");

    // Persistence round-trip
    const reloaded = new WorkspaceService({ dataDir: dir, defaultWorkspacePath: dir });
    expect(reloaded.getEffectiveProjectSettings("proj-a").execution.policy).toBe("strict");

    // Resetting override restores global defaults
    reloaded.resetProjectOverride("proj-a");
    expect(reloaded.getEffectiveProjectSettings("proj-a").hasOverride).toBe(false);
    expect(reloaded.getEffectiveProjectSettings("proj-a").execution.policy).toBe("proceed-in-sandbox");
  });

  it("reads swarm plan.json, members.json, and board.jsonl snapshots from disk", () => {
    const dir = makeTempDir("zenshi-swarm-ws-");
    const swarmDir = path.join(dir, ".zenshi", "swarm");
    fs.mkdirSync(swarmDir, { recursive: true });

    fs.writeFileSync(
      path.join(swarmDir, "plan.json"),
      JSON.stringify({
        goal: "Ship desktop shell",
        threads: [
          {
            id: "t1",
            title: "Shell",
            status: "active",
            tasks: [{ id: "k1", title: "IPC Bus", status: "done", owner: "desktop-shell" }],
          },
        ],
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(swarmDir, "members.json"),
      JSON.stringify({
        members: [
          {
            name: "desktop-shell",
            role: "architect",
            model: "sonnet-4-5",
            state: "working",
            workspaceMode: "inherit",
            lastSeenAt: 1000,
          },
        ],
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(swarmDir, "board.jsonl"),
      `${JSON.stringify({ seq: 1, agent: "desktop-shell", text: "@reviewer ready", timestamp: "2026-12-24T00:00:00Z" })}\n`,
      "utf8",
    );

    const service = new WorkspaceService({ dataDir: path.join(dir, "state"), defaultWorkspacePath: dir });
    const overview = service.getSwarmOverview(dir);
    expect(overview.active).toBe(true);
    expect(overview.goal).toBe("Ship desktop shell");
    expect(overview.members).toHaveLength(1);
    expect(overview.messages).toHaveLength(1);
    expect(overview.messages[0]?.mentions).toEqual(["reviewer"]);
  });

  it("installs marketplace registry plugins on togglePlugin(true), persists across reload, and preserves installed state when disabled", () => {
    const dir = makeTempDir("zenshi-plugins-ws-");
    const service = new WorkspaceService({ dataDir: dir, defaultWorkspacePath: dir });
    const registryId = "zenshi.registry.postgres-inspector";

    const before = service.listPlugins().find((p) => p.id === registryId);
    expect(before?.installed).toBe(false);
    expect(before?.enabled).toBe(false);

    const installed = service.togglePlugin(registryId, true);
    expect(installed.installed).toBe(true);
    expect(installed.enabled).toBe(true);

    const disabled = service.togglePlugin(registryId, false);
    expect(disabled.installed).toBe(true);
    expect(disabled.enabled).toBe(false);

    // Reload from disk and confirm installed=true, enabled=false persists
    const reloaded = new WorkspaceService({ dataDir: dir, defaultWorkspacePath: dir });
    const afterReload = reloaded.listPlugins().find((p) => p.id === registryId);
    expect(afterReload?.installed).toBe(true);
    expect(afterReload?.enabled).toBe(false);

    // Uninstalling a registry plugin resets installed=false and persists across reload
    const uninstalled = reloaded.uninstallPlugin(registryId);
    expect(uninstalled?.installed).toBe(false);
    expect(uninstalled?.enabled).toBe(false);

    const reloadedAfterUninstall = new WorkspaceService({ dataDir: dir, defaultWorkspacePath: dir });
    expect(
      reloadedAfterUninstall.listPlugins().find((p) => p.id === registryId)?.installed,
    ).toBe(false);
  });

  it("hashes local account passwords with scrypt, rejects invalid logins, and persists across reload", () => {
    const dir = makeTempDir("zenshi-auth-ws-");
    const service = new WorkspaceService({ dataDir: dir, defaultWorkspacePath: dir });

    expect(service.getAuthStatus().authenticated).toBe(false);
    expect(service.getAuthStatus().hasAccounts).toBe(false);

    const registered = service.registerLocalAccount({
      username: "ali",
      password: "secret-password",
      theme: "light",
    });
    expect(registered.authenticated).toBe(true);
    expect(registered.currentUser?.username).toBe("ali");

    // Raw password must never appear in accounts.json on disk
    const rawDisk = fs.readFileSync(path.join(dir, "accounts.json"), "utf8");
    expect(rawDisk).not.toContain("secret-password");
    expect(rawDisk).toContain("passwordHashHex");

    // Duplicate registration fails cleanly
    expect(() =>
      service.registerLocalAccount({ username: "ALI", password: "another-password" }),
    ).toThrow(/already exists/i);

    // Logout & wrong password check
    const loggedOut = service.logoutLocalAccount();
    expect(loggedOut.authenticated).toBe(false);
    expect(loggedOut.hasAccounts).toBe(true);

    expect(() =>
      service.loginLocalAccount({ username: "ali", password: "wrong-password" }),
    ).toThrow(/invalid username or password/i);

    // Valid login + disk reload round-trip
    const loggedIn = service.loginLocalAccount({
      username: "ali",
      password: "secret-password",
    });
    expect(loggedIn.authenticated).toBe(true);

    const reloaded = new WorkspaceService({ dataDir: dir, defaultWorkspacePath: dir });
    expect(reloaded.getAuthStatus().authenticated).toBe(true);
    expect(reloaded.getAuthStatus().currentUser?.username).toBe("ali");
    // Zero fake pre-seeded scheduled tasks on clean workspace startup
    expect(reloaded.listScheduledTasks()).toEqual([]);

    // Saved API keys are preserved even if subsequent routing updates send masked/omitted apiKey
    reloaded.updateRoutingConfig({
      ...reloaded.getSettings().routing,
      endpoints: [
        {
          id: "ep-custom",
          label: "Custom Relay",
          dialect: "openai-chat",
          baseUrl: "https://api.example.com/v1",
          model: "gpt-4.1",
          apiKey: "sk-real-secret-token-1234",
          apiKeyMasked: "sk-r••••••1234",
          hasApiKey: true,
          tier: "flagship",
          billing: "payg",
          priority: 1,
          weight: 50,
          enabled: true,
          health: "healthy",
        },
      ],
    });
    const afterModelEdit = reloaded.updateRoutingConfig({
      ...reloaded.getSettings().routing,
      endpoints: reloaded.getSettings().routing.endpoints.map((e) => ({
        ...e,
        model: "gpt-4.1-mini",
        apiKey: undefined,
      })),
    });
    expect(afterModelEdit.endpoints[0]?.model).toBe("gpt-4.1-mini");
    expect(afterModelEdit.endpoints[0]?.apiKey).toBe("sk-real-secret-token-1234");
  });

  it("provides interactive browser/test preview bridge in renderer client", async () => {
    vi.useFakeTimers();
    const client = createDesktopClient();
    expect(client.isElectron).toBe(false);

    const bootstrap = await client.invoke("system.getBootstrap", {});
    expect(bootstrap.projects.length).toBeGreaterThan(0);
    expect(bootstrap.slashCommands.length).toBeGreaterThanOrEqual(14);
    expect(bootstrap.settings.routing.groups.length).toBeGreaterThanOrEqual(3);

    const routeEvents: string[] = [];
    client.onAny((ev) => {
      if (ev.type.startsWith("route:")) routeEvents.push(ev.type);
    });

    await client.invoke("router.simulateRoute", { triggerFailover: true, statusCode: 429 });
    vi.advanceTimersByTime(3_000);
    expect(routeEvents).toEqual([
      "route:dispatch",
      "route:hop",
      "route:failover",
      "route:hop",
      "route:complete",
    ]);
    client.dispose();
  });
});
