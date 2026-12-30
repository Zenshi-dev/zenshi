import { contextBridge, ipcRenderer } from "electron";
import type {
  DESKTOP_IPC_CHANNELS,
  ZenshiPluginViewHostBridge,
} from "../shared/contracts.js";

/**
 * Inlined literal so Rollup emits a single standalone CJS file for Electron
 * `sandbox: true` without shared chunk `require()` calls; compile-time checked
 * against `DESKTOP_IPC_CHANNELS.PLUGIN_VIEW_MESSAGE`.
 */
const PLUGIN_VIEW_MESSAGE_CHANNEL: (typeof DESKTOP_IPC_CHANNELS)["PLUGIN_VIEW_MESSAGE"] =
  "zenshi:plugin-view:message";

/**
 * Minimal isolated preload for third-party plugin and MCP UI WebContentsViews.
 * Exposes ONLY `{ send, onMessage }` — zero Node, filesystem, or main RPC access.
 */
const zenshiViewHost: ZenshiPluginViewHostBridge = {
  send(payload: unknown): void {
    ipcRenderer.send(PLUGIN_VIEW_MESSAGE_CHANNEL, payload);
  },
  onMessage(listener: (payload: unknown) => void): () => void {
    const wrapped = (_ipcEvent: Electron.IpcRendererEvent, payload: unknown): void => {
      listener(payload);
    };
    ipcRenderer.on(PLUGIN_VIEW_MESSAGE_CHANNEL, wrapped);
    return () => {
      ipcRenderer.removeListener(PLUGIN_VIEW_MESSAGE_CHANNEL, wrapped);
    };
  },
};

contextBridge.exposeInMainWorld("zenshiViewHost", zenshiViewHost);
