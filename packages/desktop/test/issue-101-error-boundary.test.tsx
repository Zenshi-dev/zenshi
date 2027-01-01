import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { renderToStaticMarkup } from "react-dom/server";
import { Suspense } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChildProcess } from "node:child_process";
import {
  ErrorBoundary,
  lazyWithRetry,
} from "../src/renderer/components/ErrorBoundary.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import { SidecarSupervisor } from "../src/main/sidecar.js";

const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Issue #101: ErrorBoundary isolation, lazyWithRetry & render-process-gone wiring", () => {
  it("renders children cleanly inside I18nProvider and exports ErrorBoundary variants", () => {
    const html = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">
        <ErrorBoundary fallbackVariant="modal">
          <div data-testid="healthy-child">ok</div>
        </ErrorBoundary>
      </I18nProvider>,
    );
    expect(html).toContain('data-testid="healthy-child"');
  });

  it("captures thrown render error via getDerivedStateFromError and renders fallback card with controls", () => {
    const boom = new Error("settings boom");
    const derived = ErrorBoundary.getDerivedStateFromError(boom);
    expect(derived.hasError).toBe(true);
    expect(derived.error).toBe(boom);

    const onClose = vi.fn();
    const instance = new ErrorBoundary({
      fallbackVariant: "page",
      onClose,
      children: null,
    });
    // Simulate React setting derived error state before rendering fallback.
    (instance as unknown as { state: unknown }).state = {
      hasError: true,
      error: boom,
      componentStack: "\n    at SettingsView",
      copied: false,
    };

    const html = renderToStaticMarkup(
      <I18nProvider mode="zh-CN">{instance.render()}</I18nProvider>,
    );
    expect(html).toContain('data-testid="error-boundary-fallback"');
    expect(html).toContain('data-variant="page"');
    expect(html).toContain("settings boom");
    expect(html).toContain('data-testid="error-boundary-copy"');
    expect(html).toContain('data-testid="error-boundary-close"');
    expect(html).toContain('data-testid="error-boundary-reload"');
    expect(html).toContain('data-testid="error-boundary-retry"');
    expect(html).toContain("<details");
    expect(html).toContain("focus-visible:ring-[var(--zenshi-focus-ring)]");
  });

  it("auto-resets error state when resetKeys change", () => {
    const instance = new ErrorBoundary({
      fallbackVariant: "modal",
      resetKeys: [true, "general"],
      children: null,
    });
    const setStateSpy = vi.fn();
    (instance as unknown as { state: unknown }).state = {
      hasError: true,
      error: new Error("boom"),
      componentStack: null,
      copied: false,
    };
    instance.setState = setStateSpy;

    instance.componentDidUpdate({
      fallbackVariant: "modal",
      resetKeys: [true, "general"],
      children: null,
    });
    expect(setStateSpy).not.toHaveBeenCalled();

    instance.componentDidUpdate({
      fallbackVariant: "modal",
      resetKeys: [false, "general"],
      children: null,
    });
    expect(setStateSpy).toHaveBeenCalledWith({
      hasError: false,
      error: null,
      componentStack: null,
      copied: false,
    });
  });

  it("lazyWithRetry retries a transient dynamic import failure once before resolving", async () => {
    let attempts = 0;
    const LazyComp = lazyWithRetry(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("ChunkLoadError: transient");
      }
      return { default: () => <span>recovered</span> };
    }, 1);

    // Trigger React lazy payload initializer directly.
    const payload = (LazyComp as unknown as { _init: (p: unknown) => unknown; _payload: unknown });
    let caught: unknown;
    try {
      payload._init(payload._payload);
    } catch (thenable) {
      caught = thenable;
    }
    if (caught && typeof (caught as Promise<unknown>).then === "function") {
      await caught;
    }
    expect(attempts).toBe(2);

    const rendered = renderToStaticMarkup(
      <Suspense fallback={null}>
        <LazyComp />
      </Suspense>,
    );
    expect(rendered).toContain("recovered");
  });

  it("wires ErrorBoundary + lazyWithRetry in main.tsx and App.tsx and render-process-gone in main/index.ts", () => {
    const mainSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, "../src/renderer/main.tsx"),
      "utf8",
    );
    expect(mainSrc).toContain('fallbackVariant="page"');

    const appSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, "../src/renderer/App.tsx"),
      "utf8",
    );
    expect(appSrc).toContain("lazyWithRetry");
    expect(appSrc).toContain('fallbackVariant="modal"');
    expect(appSrc).toContain("resetKeys={[settingsModalOpen, settingsTab]}");
    expect(appSrc).toContain('fallbackVariant="panel"');
    expect(appSrc).toContain("resetKeys={[auxPaneOpen, auxPaneTab]}");

    const electronMainSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, "../src/main/index.ts"),
      "utf8",
    );
    expect(electronMainSrc).toContain('win.webContents.on("render-process-gone"');
    expect(electronMainSrc).toContain('details.reason === "crashed" || details.reason === "oom"');
  });

  it("passes ZENSHI_RESOURCES_PATH when spawning sidecar and preserves explicit caller overrides", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-sidecar-env-"));
    tempDirs.push(dir);
    const binPath = path.join(dir, "bin.js");
    fs.writeFileSync(binPath, "", "utf8");

    const procDescriptor = Object.getOwnPropertyDescriptor(process, "resourcesPath");
    Object.defineProperty(process, "resourcesPath", {
      value: path.join(dir, "resources"),
      configurable: true,
    });

    try {
      const capturedEnvs: NodeJS.ProcessEnv[] = [];
      const fakeSpawn = (_cmd: string, _args: readonly string[], opts: { env: NodeJS.ProcessEnv }) => {
        capturedEnvs.push(opts.env);
        const emitter = new EventEmitter() as ChildProcess;
        Object.assign(emitter, {
          pid: 99999,
          exitCode: 0,
          killed: false,
          stdin: new PassThrough(),
          stdout: new PassThrough(),
          stderr: new PassThrough(),
        });
        return emitter;
      };

      const defaultSup = new SidecarSupervisor({
        cliBinPath: binPath,
        env: { PATH: process.env["PATH"] ?? "" },
        spawnImpl: fakeSpawn,
      });
      defaultSup.start();
      expect(capturedEnvs[0]?.["ZENSHI_RESOURCES_PATH"]).toBe(path.join(dir, "resources"));
      await defaultSup.stop();

      const customSup = new SidecarSupervisor({
        cliBinPath: binPath,
        env: { ZENSHI_RESOURCES_PATH: path.join(dir, "override-resources") },
        spawnImpl: fakeSpawn,
      });
      customSup.start();
      expect(capturedEnvs[1]?.["ZENSHI_RESOURCES_PATH"]).toBe(path.join(dir, "override-resources"));
      await customSup.stop();
    } finally {
      if (procDescriptor) {
        Object.defineProperty(process, "resourcesPath", procDescriptor);
      } else {
        delete (process as { resourcesPath?: string }).resourcesPath;
      }
    }
  });
});
