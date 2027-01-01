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
  body { --signal: var(--accent); }
  body[data-phase="observing"] { --signal: #67d5ff; }
  body[data-phase="waiting"] { --signal: #ffca73; }
  body[data-phase="thinking"] { --signal: #b3bad2; }
`;

// The ribbon repeats twice around the perimeter. Every strip starts where its
// predecessor ends. Only 24 DIP along the edges participate in the animation.
export const COMPUTER_RIM_HTML = `${head}
  body {
    pointer-events: none; forced-color-adjust: none;
    --period: calc(100vw + 100vh);
    --spectrum: var(--accent), ${colors(SAKURA_TO_NIGHT_WAVE_PALETTE)}, #67e8f9, var(--accent);
  }
  body[data-phase="observing"] { --spectrum: #38bdf8, ${colors(DAYLIGHT_WAVE_PALETTE)}, #38bdf8; opacity: .78; }
  body[data-phase="waiting"] { --spectrum: #ed9d3d, #ffe2a2, #ffa54f, #ffd477, #ed9d3d; opacity: .9; }
  body[data-phase="thinking"] { --spectrum: #8b9ab7, #c2cce0, #93a9cc, #8b9ab7; opacity: .54; }
  .edge {
    position: absolute; top: 0; left: 0; width: 100vw; height: 24px;
    overflow: hidden; transform-origin: top left;
    mask-image: linear-gradient(#000 0 2px, #0009 3px, #0005 6px, #0002 11px, #0000 24px);
  }
  .edge::before {
    content: ""; display: block; height: 100%; width: calc(100% + var(--period));
    background: linear-gradient(90deg, var(--spectrum)) var(--offset, 0px) 0 / var(--period) 100% repeat-x;
  }
  .right, .left { width: 100vh; --offset: -100vw; }
  .right { left: 100%; transform: rotate(90deg); }
  .bottom { top: 100%; left: 100%; transform: rotate(180deg); }
  .left { top: 100%; transform: rotate(270deg); }
  #cursor {
    position: absolute; width: 24px; height: 24px; border-radius: 50%; transform: translate(-50%, -50%);
    border: 2px solid var(--signal); box-shadow: 0 0 0 1px #fff9, 0 0 10px var(--signal);
  }
  @media (prefers-reduced-motion: no-preference) {
    body[data-phase="operating"][data-animate="true"] .edge::before { animation: flow 10s linear infinite; }
    @keyframes flow { to { transform: translateX(calc(-1 * var(--period))); } }
  }
</style></head><body aria-hidden="true">
<i class="edge"></i><i class="edge right"></i><i class="edge bottom"></i><i class="edge left"></i>
<div id="cursor" hidden></div></body></html>`;

export const COMPUTER_CONTROL_HTML = `${head}
  main {
    width: 100%; height: 100%;
    display: flex; align-items: center; gap: 10px; padding: 5px 6px 5px 14px;
    border: 1px solid #ffffff38; border-radius: 17px; background: #171920f7;
    color: #f8f9fc; font: 13px/1.35 system-ui, sans-serif;
  }
  #signal { flex: none; width: 9px; height: 9px; border-radius: 50%; background: var(--signal);
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--signal) 16%, transparent), inset 0 0 0 1px #ffffff54; }
  #status { flex: 1; min-width: 0; }
  #label, #detail { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #label { font-weight: 600; }
  #detail { color: #c0c6d4; font-size: 12px; margin-top: 2px; }
  button {
    display: flex; align-items: center; justify-content: center; gap: 7px; height: 100%; padding: 0 12px;
    border-radius: 11px; border: 1px solid #ff9d993d; background: #552a32; color: #ffe2e1;
    font: inherit; font-weight: 600; white-space: nowrap; cursor: pointer; outline: none;
  }
  button::before { content: ""; background: #ff938f; width: 10px; height: 10px; border-radius: 2px; }
  button:hover { background: #74303d; }
  button:active { background: #943844; }
  button:focus-visible { outline: 2px solid white; outline-offset: 1px; }
  kbd { font: 11px/1.4 system-ui, sans-serif; padding: 0 4px; border-radius: 4px; border: 1px solid #ffffff55; }
  @media (max-width: 280px) { #signal { display: none; } main { padding-left: 6px; gap: 4px; } button { padding: 0 6px; } }
</style></head><body><main>
<span id="signal" aria-hidden="true"></span>
<div id="status" role="status" aria-live="polite" aria-atomic="true"><strong id="label"></strong><span id="detail" dir="auto"></span></div>
<button type="button" id="stop"><span id="stop-label"></span><kbd id="esc" hidden>Esc</kbd></button></main></body></html>`;
