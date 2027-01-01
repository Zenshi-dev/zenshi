import { ipcRenderer } from "electron";
import type { ComputerOverlayFrame } from "../shared/computer-overlay.js";

// This preload is private to two script-free HUD documents. No bridge, raw IPC,
// or input arguments are exposed to the page or to the main app's renderer.
window.addEventListener("DOMContentLoaded", () => {
  const stop = document.getElementById("stop");
  const cursor = document.getElementById("cursor");
  stop?.addEventListener("click", (event) => {
    if (event.isTrusted) ipcRenderer.send("computer-hud:stop");
  });

  ipcRenderer.on("computer-hud:frame", (_event, revision: number, frame: ComputerOverlayFrame) => {
    document.documentElement.lang = frame.lang;
    document.body.dataset.phase = frame.phase;
    document.body.dataset.animate = String(frame.animate);
    document.body.style.setProperty("--accent", frame.accent);
    if (stop) {
      document.getElementById("label")!.textContent = frame.label;
      document.getElementById("detail")!.textContent = frame.detail;
      document.getElementById("stop-label")!.textContent = frame.stop;
      document.getElementById("esc")!.hidden = !frame.esc;
      stop.title = frame.stopTitle;
      stop.setAttribute("aria-label", frame.stopTitle);
      if (frame.esc) stop.setAttribute("aria-keyshortcuts", "Escape");
      else stop.removeAttribute("aria-keyshortcuts");
    } else if (cursor) {
      cursor.hidden = !frame.cursor;
      if (frame.cursor) {
        cursor.style.left = `${frame.cursor.x}px`;
        cursor.style.top = `${frame.cursor.y}px`;
      }
    } else {
      return;
    }
    ipcRenderer.send("computer-hud:rendered", revision);
  });
}, { once: true });
