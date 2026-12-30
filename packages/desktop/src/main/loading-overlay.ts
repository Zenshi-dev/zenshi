import crypto from "node:crypto";
import { type BrowserWindow, WebContentsView } from "electron";

const OVERLAY_ACTION_ORIGIN = "https://zenshi-loading.invalid";
const WINDOW_ACTIONS = ["minimize", "maximize", "close"] as const;
type OverlayWindowAction = (typeof WINDOW_ACTIONS)[number];

export function parseLoadingOverlayAction(
  rawUrl: string | undefined,
  expectedToken: string | undefined,
): OverlayWindowAction | undefined {
  if (!expectedToken || typeof rawUrl !== "string") return undefined;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return undefined;
  }
  if (
    parsed.origin !== OVERLAY_ACTION_ORIGIN ||
    parsed.searchParams.get("token") !== expectedToken
  ) {
    return undefined;
  }
  return WINDOW_ACTIONS.find((act) => parsed.pathname === `/${act}`);
}

export interface StartupLoadingOverlayOptions {
  readonly foregroundHex: string;
  readonly backgroundHex: string;
  readonly maskDataUrl?: string;
  readonly drawWindowControls?: boolean;
  readonly minDisplayMs?: number;
}

function buildLoadingOverlayHtml(
  foregroundHex: string,
  backgroundHex: string,
  maskDataUrl: string | undefined,
  token: string | undefined,
): string {
  const controlsMarkup = token
    ? `
    <div class="win-controls">
      <a class="win-btn" href="${OVERLAY_ACTION_ORIGIN}/minimize?token=${token}" aria-label="Minimize">
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3 8h10"/></svg>
      </a>
      <a class="win-btn" href="${OVERLAY_ACTION_ORIGIN}/maximize?token=${token}" aria-label="Maximize">
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="3" y="3" width="10" height="10" rx="1"/></svg>
      </a>
      <a class="win-btn win-close" href="${OVERLAY_ACTION_ORIGIN}/close?token=${token}" aria-label="Close">
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M4 4l8 8M12 4l-8 8"/></svg>
      </a>
    </div>`
    : "";

  const emblemMarkup = maskDataUrl
    ? `<div class="emblem-mask" aria-hidden="true"></div>`
    : `<svg class="emblem-svg" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <circle cx="32" cy="32" r="6" fill="currentColor"/>
        <path d="M32 6C35 16 35 21 32 24C29 21 29 16 32 6Z" fill="currentColor"/>
        <path d="M48.7 12.1C44.5 21.3 41.2 24.8 37.1 25.9C36.6 21.7 39.6 17.6 48.7 12.1Z" fill="currentColor"/>
        <path d="M57.6 27.5C48.2 31.1 43.4 31.8 39.9 29.8C42.2 26.3 47 25.1 57.6 27.5Z" fill="currentColor"/>
        <path d="M54.5 45C45 41.9 41 39.4 39.3 35.6C43.3 34.4 47.9 36.6 54.5 45Z" fill="currentColor"/>
        <path d="M40.9 56.4C36.1 47.6 34.7 42.9 36.2 39.1C39.9 40.9 41.8 45.6 40.9 56.4Z" fill="currentColor"/>
        <path d="M23.1 56.4C22.2 45.6 24.1 40.9 27.8 39.1C29.3 42.9 27.9 47.6 23.1 56.4Z" fill="currentColor"/>
        <path d="M9.5 45C16.1 36.6 20.7 34.4 24.7 35.6C23 39.4 19 41.9 9.5 45Z" fill="currentColor"/>
        <path d="M6.4 27.5C17 25.1 21.8 26.3 24.1 29.8C20.6 31.8 15.8 31.1 6.4 27.5Z" fill="currentColor"/>
        <path d="M15.3 12.1C24.4 17.6 27.4 21.7 26.9 25.9C22.8 24.8 19.5 21.3 15.3 12.1Z" fill="currentColor"/>
      </svg>`;

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'" />
<style>
  :root {
    --ink: ${foregroundHex};
    --bg: ${backgroundHex};
    --accent: #2563EB;
    --spring-shape: linear(0.0000,0.0510,0.1692,0.3153,0.4639,0.6001,0.7163,0.8102,0.8823,0.9350,0.9717,0.9955,1.0098,1.0171,1.0198,1.0195,1.0175,1.0147,1.0117,1.0089,1.0064,1.0044,1.0028,1.0016,1.0000);
    --spring-stretch: linear(0.0000,0.0740,0.2474,0.4594,0.6666,0.8422,0.9740,1.0602,1.1060,1.1202,1.1126,1.0924,1.0670,1.0419,1.0204,1.0042,0.9934,0.9875,0.9856,0.9863,0.9887,0.9917,0.9947,0.9974,1.0000);
  }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    background: var(--bg);
    color: var(--ink);
    font-family: system-ui, -apple-system, sans-serif;
    overflow: hidden;
    -webkit-app-region: drag;
    -webkit-user-select: none;
    user-select: none;
    transition: opacity 320ms cubic-bezier(0.16, 1, 0.3, 1);
  }
  body.fade-out {
    opacity: 0;
  }
  .stage {
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  /* Command-scale 208x208 pond that shrinks to 0.56 and rises on handoff */
  .pond {
    position: relative;
    width: 208px;
    height: 208px;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: transform 340ms var(--spring-shape);
  }
  body.fade-out .pond {
    transform: translateY(-48px) scale(0.56);
  }
  .ring {
    position: absolute;
    inset: 0;
    width: 208px;
    height: 208px;
    overflow: visible;
  }
  .ring path, .ring circle {
    fill: none;
    stroke-width: 2.2;
    stroke-linecap: round;
  }
  .arc-base {
    stroke: color-mix(in srgb, var(--ink) 10%, transparent);
    stroke-dasharray: 100 200;
    stroke-dashoffset: 0;
    animation: ring-draw 420ms cubic-bezier(0.3, 0.7, 0.4, 1) backwards;
  }
  .arc-fill {
    stroke: color-mix(in srgb, var(--accent) 82%, var(--ink));
    stroke-dasharray: 100 200;
    stroke-dashoffset: 101;
  }
  .arc-1 .arc-fill {
    animation: arc-complete 300ms cubic-bezier(0.3, 0.7, 0.4, 1) 60ms forwards;
  }
  .arc-2 .arc-fill {
    animation: arc-complete 320ms cubic-bezier(0.3, 0.7, 0.4, 1) 220ms forwards;
  }
  .arc-3 .arc-fill {
    animation: arc-complete 340ms cubic-bezier(0.3, 0.7, 0.4, 1) 380ms forwards;
  }
  .arc-glow {
    stroke: color-mix(in srgb, var(--accent) 90%, #ffffff);
    stroke-width: 2.6;
    stroke-dasharray: 24 200;
    stroke-dashoffset: 24;
    animation: arc-runner 1.35s cubic-bezier(0.4, 0, 0.2, 1) infinite;
  }
  .ring-full {
    stroke: color-mix(in srgb, var(--accent) 86%, var(--ink));
    stroke-dasharray: 100 200;
    stroke-dashoffset: 101;
    opacity: 0;
    transition: stroke-dashoffset 220ms ease-out, opacity 220ms ease-out;
  }
  body.fade-out .ring-full {
    stroke-dashoffset: 0;
    opacity: 0.9;
  }
  .mark-carrier {
    width: 112px;
    height: 112px;
    display: flex;
    align-items: center;
    justify-content: center;
    animation:
      mark-veil 480ms cubic-bezier(0.16, 1, 0.3, 1) both,
      mark-surface 560ms var(--spring-stretch) both;
  }
  .emblem-mask {
    width: 112px;
    height: 112px;
    background-color: var(--ink);
    -webkit-mask-image: url("${maskDataUrl ?? ""}");
    -webkit-mask-size: contain;
    -webkit-mask-repeat: no-repeat;
    -webkit-mask-position: center;
    mask-image: url("${maskDataUrl ?? ""}");
    mask-size: contain;
    mask-repeat: no-repeat;
    mask-position: center;
    opacity: 0.86;
  }
  .emblem-svg {
    width: 104px;
    height: 104px;
    color: var(--ink);
    opacity: 0.86;
  }
  @keyframes ring-draw {
    from { stroke-dashoffset: 101; }
  }
  @keyframes arc-complete {
    to { stroke-dashoffset: 0; }
  }
  @keyframes arc-runner {
    from { stroke-dashoffset: 24; }
    to { stroke-dashoffset: -101; }
  }
  @keyframes mark-veil {
    from {
      opacity: 0;
      filter: blur(6px);
    }
  }
  @keyframes mark-surface {
    from {
      transform: translateY(28px) scale(0.86);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .pond, .arc-base, .arc-fill, .arc-glow, .ring-full, .mark-carrier {
      animation: none !important;
      transition: none !important;
      filter: none !important;
      transform: none !important;
    }
    .arc-fill { stroke-dashoffset: 0; }
    .arc-glow { display: none; }
  }
  .win-controls {
    position: fixed;
    top: 6px;
    right: 10px;
    display: flex;
    align-items: center;
    gap: 2px;
    -webkit-app-region: no-drag;
  }
  .win-btn {
    width: 28px;
    height: 28px;
    border-radius: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--ink);
    opacity: 0.72;
    text-decoration: none;
    transition: background-color 140ms ease, color 140ms ease, opacity 140ms ease;
  }
  .win-btn:hover {
    opacity: 1;
    background-color: color-mix(in srgb, var(--ink) 9%, transparent);
  }
  .win-close:hover {
    background-color: #E81123;
    color: #FFFFFF;
  }
</style>
</head>
<body>
  ${controlsMarkup}
  <div class="stage">
    <div class="pond">
      <svg class="ring" viewBox="0 0 220 220" aria-hidden="true">
        <g class="arc arc-1">
          <path class="arc-base" d="M119.24 4.40A106 106 0 0 1 206.07 154.80" pathLength="100"/>
          <path class="arc-fill" d="M119.24 4.40A106 106 0 0 1 206.07 154.80" pathLength="100"/>
        </g>
        <g class="arc arc-2">
          <path class="arc-base" d="M196.83 170.80A106 106 0 0 1 23.17 170.80" pathLength="100"/>
          <path class="arc-fill" d="M196.83 170.80A106 106 0 0 1 23.17 170.80" pathLength="100"/>
          <path class="arc-glow" d="M196.83 170.80A106 106 0 0 1 23.17 170.80" pathLength="100"/>
        </g>
        <g class="arc arc-3">
          <path class="arc-base" d="M13.93 154.80A106 106 0 0 1 100.76 4.40" pathLength="100"/>
          <path class="arc-fill" d="M13.93 154.80A106 106 0 0 1 100.76 4.40" pathLength="100"/>
        </g>
        <circle class="ring-full" cx="110" cy="110" r="106" pathLength="100" transform="rotate(-90 110 110)"/>
      </svg>
      <div class="mark-carrier">
        ${emblemMarkup}
      </div>
    </div>
  </div>
</body>
</html>`;
}

/**
 * Attach a smooth, zero-flash `WebContentsView` startup stage that renders a
 * 208px 3-arc progress ring around a 112px Zenshi emblem, then closes the ring
 * and scales down (`1 -> 0.56`) while rising cleanly into the workbench.
 */
export function attachStartupLoadingOverlay(
  win: BrowserWindow,
  options: StartupLoadingOverlayOptions,
): () => void {
  const mountedAt = Date.now();
  const minDisplayMs = options.minDisplayMs ?? 480;
  const view = new WebContentsView({
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  const token = options.drawWindowControls
    ? crypto.randomBytes(16).toString("hex")
    : undefined;
  const html = buildLoadingOverlayHtml(
    options.foregroundHex,
    options.backgroundHex,
    options.maskDataUrl,
    token,
  );

  view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  const onWillNavigate = (event: Electron.Event, url: string): void => {
    event.preventDefault();
    const action = parseLoadingOverlayAction(url, token);
    if (!action || win.isDestroyed()) return;
    if (action === "minimize") {
      win.minimize();
    } else if (action === "maximize") {
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    } else {
      win.close();
    }
  };
  view.webContents.on("will-navigate", onWillNavigate);

  const syncBounds = (): void => {
    if (win.isDestroyed() || view.webContents.isDestroyed()) return;
    const [width = 0, height = 0] = win.getContentSize();
    view.setBounds({ x: 0, y: 0, width, height });
  };

  win.contentView.addChildView(view);
  syncBounds();
  win.on("resize", syncBounds);

  void view.webContents.loadURL(
    `data:text/html;charset=utf-8,${encodeURIComponent(html)}`,
  );

  let disposed = false;
  let fadeTimer: ReturnType<typeof setTimeout> | null = null;
  let removeTimer: ReturnType<typeof setTimeout> | null = null;

  const finalizeRemoval = (): void => {
    if (disposed) return;
    disposed = true;
    if (fadeTimer) clearTimeout(fadeTimer);
    if (removeTimer) clearTimeout(removeTimer);
    view.webContents.off("will-navigate", onWillNavigate);
    try {
      if (!win.isDestroyed()) {
        win.off("resize", syncBounds);
        win.contentView.removeChildView(view);
      }
    } catch {
      // Window closed rapidly during teardown
    }
    try {
      if (!view.webContents.isDestroyed()) {
        view.webContents.close();
      }
    } catch {
      // Ignore already-closed guest webContents
    }
  };

  const beginSmoothDismiss = (): void => {
    if (disposed) return;
    const elapsed = Date.now() - mountedAt;
    const remaining = Math.max(0, minDisplayMs - elapsed);
    fadeTimer = setTimeout(() => {
      if (disposed || view.webContents.isDestroyed()) {
        finalizeRemoval();
        return;
      }
      void view.webContents
        .executeJavaScript(`document.body.classList.add("fade-out");`)
        .catch(() => {})
        .finally(() => {
          removeTimer = setTimeout(finalizeRemoval, 340);
        });
    }, remaining);
  };

  const hostWebContents = win.webContents;
  hostWebContents.once("did-finish-load", beginSmoothDismiss);
  win.once("closed", () => {
    try {
      if (!hostWebContents.isDestroyed()) {
        hostWebContents.off("did-finish-load", beginSmoothDismiss);
      }
    } catch {
      // Host webContents already torn down during window close
    }
    finalizeRemoval();
  });

  return finalizeRemoval;
}
