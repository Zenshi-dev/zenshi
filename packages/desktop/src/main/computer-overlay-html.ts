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

// The stop target has a fixed minimum size and never competes with app names.
// No backdrop filters: the native surface must be legible over any desktop.
export const COMPUTER_CONTROL_HTML = `${head}
  main {
    --outer: 18px; --inset: 7px;
    width: 100%; height: 100%; color-scheme: dark;
    display: flex; align-items: center; gap: 8px; padding: calc(var(--inset) - 1px); padding-left: 11px;
    border: 1px solid #ffffff42; border-radius: var(--outer); corner-shape: superellipse(1.5);
    background: radial-gradient(ellipse 120px 82px at 2% 0%, color-mix(in srgb, var(--signal) 17%, transparent), transparent), #15171dfc;
    box-shadow: inset 0 1px 0 #ffffff08, inset 0 -1px 0 #0004;
    color: #f9fafc; font: 13px/1.35 system-ui, sans-serif;
  }
  #signal {
    flex: none; display: grid; place-items: center; width: 32px; height: 32px; color: var(--signal);
    border-radius: 50%; background: color-mix(in srgb, currentColor 12%, transparent);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, currentColor 22%, transparent);
  }
  svg { display: none; width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
  [data-phase="operating"] .pointer, [data-phase="waiting"] .pause,
  [data-phase="observing"] .eye, [data-phase="thinking"] .dots { display: block; }
  #status { flex: 1; min-width: 0; }
  #label, #detail { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #label { font-weight: 600; }
  #detail { color: #bec4d1; font-size: 12px; margin-top: 2px; }
  button {
    flex: none; display: flex; align-items: center; justify-content: center; gap: 7px; height: 100%; padding: 0 9px;
    border-radius: calc(var(--outer) - var(--inset)); corner-shape: superellipse(1.5);
    border: 1px solid #ffada92e; background: #47272e; color: #ffcfcd;
    font: inherit; font-weight: 600; white-space: nowrap; cursor: pointer; outline: none;
  }
  button::before { content: ""; background: #ffa09c; width: 10px; height: 10px; border-radius: 2px; corner-shape: inherit; }
  button:hover { background: #682e38; }
  button:active { background: #812e3a; }
  button:focus-visible { outline: 2px solid white; outline-offset: 1px; }
  kbd { font: 11px/1.5 system-ui, sans-serif; padding: 0 4px; border-radius: 4px; corner-shape: inherit; border: 1px solid #ffc4c14d; }
  @media (max-width: 375px) { #signal { display: none; } main { gap: 6px; } button { padding: 0 8px; } }
  @media (max-width: 344px) { kbd { display: none; } button { gap: 5px; } }
  @media (max-width: 300px) { main { font-size: 12px; padding-left: 8px; } button { padding: 0 6px; } button::before { display: none; } }
  @media (prefers-reduced-motion: no-preference) {
    [data-animate="true"] .dots circle { animation: breathe 1.5s ease-in-out infinite; }
    .dots circle:nth-child(2) { animation-delay: .18s; }
    .dots circle:nth-child(3) { animation-delay: .36s; }
    @keyframes breathe { 50% { opacity: .35; } }
  }
</style></head><body><main>
<span id="signal" aria-hidden="true">
  <svg class="pointer" viewBox="0 0 24 24"><path d="m4 3 16 7-7 2.5L10 20Z" fill="currentColor" fill-opacity=".15"/><path d="m13 13 7 7"/></svg>
  <svg class="eye" viewBox="0 0 24 24"><path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>
  <svg class="pause" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M10 9v6m4-6v6"/></svg>
  <svg class="dots" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/></svg>
</span>
<div id="status" role="status" aria-live="polite" aria-atomic="true"><strong id="label"></strong><span id="detail" dir="auto"></span></div>
<button type="button" id="stop"><span id="stop-label"></span><kbd id="esc" hidden>Esc</kbd></button></main></body></html>`;
