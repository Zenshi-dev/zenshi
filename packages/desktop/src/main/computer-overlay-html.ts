import {
  DAYLIGHT_WAVE_PALETTE,
  SAKURA_TO_NIGHT_WAVE_PALETTE,
  type RgbTuple,
} from "../shared/liquid-palette.js";

const colors = (palette: readonly RgbTuple[]) => palette.map((rgb) => `rgb(${rgb.join(" ")})`).join(",");
const head = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<style>
  * { box-sizing: border-box; }
  html, body { width: 100%; height: 100%; margin: 0; background: transparent; overflow: hidden; user-select: none; }
  body { --signal: color-mix(in srgb, var(--accent, #568aff) 55%, #d3e6ff); }
  body[data-phase="observing"] { --signal: #79dafa; }
  body[data-phase="waiting"] { --signal: #ffd18d; }
  body[data-phase="thinking"] { --signal: #bcbcec; }
`;

// All four narrow strips sample the same two laps of the palette. The masks
// meet at the diagonal of each corner; the middle of the screen stays clear.
export const COMPUTER_RIM_HTML = `${head}
  body {
    pointer-events: none; forced-color-adjust: none;
    --depth: clamp(18px, 2.6vmin, 34px);
    --period: calc(100vw + 100vh);
    --spectrum: var(--signal), #88eaff, ${colors(SAKURA_TO_NIGHT_WAVE_PALETTE)}, #a5c8ff, var(--signal);
    --fade: #000 0 1.5px, #000a 3px, #0005 26%, #0002 52%, transparent;
  }
  body[data-phase="observing"] { --spectrum: #8de9ff, ${colors(DAYLIGHT_WAVE_PALETTE)}, #8de9ff; opacity: .8; }
  body[data-phase="waiting"] { --spectrum: #ffa95e, #ffeac5, #ffbc69, #ffd88c, #ffa95e; opacity: .92; }
  body[data-phase="thinking"] { --spectrum: #99abdc, #d7ceff, #a7d3ff, #99abdc; opacity: .58; }
  .edge {
    position: absolute; top: 0; left: 0; width: 100vw; height: var(--depth);
    overflow: hidden; transform-origin: top left;
    background: linear-gradient(90deg, var(--spectrum)) var(--offset, 0px) 0 / var(--period) 100% repeat-x;
    clip-path: polygon(0 0, 100% 0, calc(100% - var(--depth) + 1px) 100%, calc(var(--depth) - 1px) 100%);
    --bend: transparent 0%, #0002 48%, #0005 74%, #000a calc(100% - 3px), #000 calc(100% - 1.5px);
    mask:
      radial-gradient(circle var(--depth) at 100% 100%, var(--bend)) left / var(--depth) 100% no-repeat,
      linear-gradient(var(--fade)) center / calc(100% - 2 * var(--depth) + 1px) 100% no-repeat,
      radial-gradient(circle var(--depth) at 0% 100%, var(--bend)) right / var(--depth) 100% no-repeat;
  }
  .edge::before {
    content: ""; display: block; height: 100%; width: 100%;
    background: linear-gradient(90deg, var(--spectrum)) var(--offset, 0px) 0 / var(--period) 100% repeat-x;
  }
  .right, .left { width: 100vh; --offset: -100vw; }
  .right { left: 100%; transform: rotate(90deg); }
  .bottom { top: 100%; left: 100%; transform: rotate(180deg); }
  .left { top: 100%; transform: rotate(270deg); }
  #cursor {
    position: absolute; width: 24px; height: 24px; border-radius: 50%; transform: translate(-50%, -50%);
    border: 2px solid var(--signal); box-shadow: 0 0 0 1px #14213a66, 0 0 10px var(--signal);
  }
  @media (prefers-reduced-motion: no-preference) {
    body[data-phase="operating"][data-animate="true"] .edge::before { animation: flow 8s linear infinite; }
    @keyframes flow { to { background-position-x: calc(var(--offset, 0px) + var(--period)); } }
  }
</style></head><body aria-hidden="true">
<i class="edge"></i><i class="edge right"></i><i class="edge bottom"></i><i class="edge left"></i>
<div id="cursor" hidden></div></body></html>`;

// Intrinsic width is measured in the isolated preload, never from the app name.
export const COMPUTER_CONTROL_HTML = `${head}
  :root { color-scheme: light dark; }
  :root[data-theme="light"] { color-scheme: light; }
  :root[data-theme="dark"] { color-scheme: dark; }
  main {
    display: flex; align-items: center; gap: 8px; padding: 0 4px 0 15px; height: 100%; width: 100%;
    color: light-dark(#242529, #f3f3f4); background: light-dark(#fcfcfd, #222327);
    border: 1px solid light-dark(#17181b30, #ffffff38); border-radius: 999px;
    font: 500 13px/18px system-ui, sans-serif; white-space: nowrap;
  }
  #signal {
    flex: none; width: 8px; height: 8px; border-radius: 50%;
    background: color-mix(in srgb, var(--accent, #3a83f7) 80%, currentColor);
  }
  [data-phase="waiting"] #signal { background: light-dark(#b86b0a, #f6b652); }
  [data-phase="thinking"] #signal { background: light-dark(#747781, #acaeb9); }
  #label { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; }
  main::after { content: ""; flex: none; width: 1px; height: 14px; background: currentColor; opacity: .18; margin-left: 4px; }
  button {
    order: 1; flex: none; min-width: 48px; height: 30px; padding: 0 10px; margin-left: -4px;
    color: inherit; font: inherit; font-weight: 600; background: transparent; border: 0;
    border-radius: 999px; cursor: pointer; outline: none;
  }
  button:hover { background: light-dark(#11131a0d, #ffffff14); }
  button:active { background: light-dark(#11131a19, #ffffff24); }
  button:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }
  @media (prefers-reduced-motion: no-preference) {
    body[data-animate="true"] main { animation: appear 140ms ease-out; }
    [data-phase="operating"][data-animate="true"] #signal { animation: breathe 1.8s ease-in-out infinite; }
    @keyframes appear { from { opacity: .72; } }
    @keyframes breathe { 50% { opacity: .55; transform: scale(.78); } }
  }
  @media (forced-colors: active) { #signal { background: CanvasText; } button { border: 1px solid ButtonText; } }
</style></head><body><main>
<span id="signal" aria-hidden="true"></span>
<span id="label" role="status" aria-live="polite" aria-atomic="true" dir="auto"></span>
<button type="button" id="stop"></button></main></body></html>`;
