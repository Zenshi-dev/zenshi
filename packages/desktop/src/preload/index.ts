import { contextBridge, ipcRenderer, webUtils } from "electron";
import {
  DESKTOP_IPC_CHANNELS,
  type DesktopEvent,
  type DesktopRpcMap,
  type DesktopRpcMethod,
  type DesktopRpcResultEnvelope,
  type ZenshiDesktopBridge,
  type ResolvedTheme,
  type WindowControlRequest,
  type WindowControlResponse,
} from "../shared/contracts.js";

function invokeWindow(request: WindowControlRequest): Promise<WindowControlResponse> {
  return ipcRenderer.invoke(DESKTOP_IPC_CHANNELS.WINDOW, request) as Promise<WindowControlResponse>;
}

const zenshiBridge: ZenshiDesktopBridge = {
  async invoke<M extends DesktopRpcMethod>(
    method: M,
    params: DesktopRpcMap[M]["params"],
  ): Promise<DesktopRpcMap[M]["result"]> {
    const response = (await ipcRenderer.invoke(DESKTOP_IPC_CHANNELS.RPC, {
      method,
      params,
    })) as DesktopRpcResultEnvelope;

    if (!response || typeof response !== "object") {
      throw new Error(`Invalid IPC response for method "${method}".`);
    }
    if (!response.ok) {
      throw new Error(`[${response.code}] ${response.message}`);
    }
    return response.data as DesktopRpcMap[M]["result"];
  },

  onEvent(listener: (event: DesktopEvent) => void): () => void {
    const wrapped = (_ipcEvent: Electron.IpcRendererEvent, payload: DesktopEvent): void => {
      listener(payload);
    };
    ipcRenderer.on(DESKTOP_IPC_CHANNELS.EVENT, wrapped);
    return () => {
      ipcRenderer.removeListener(DESKTOP_IPC_CHANNELS.EVENT, wrapped);
    };
  },

  getPathForFile(file: File): string {
    try {
      return typeof webUtils?.getPathForFile === "function" ? webUtils.getPathForFile(file) : "";
    } catch {
      return "";
    }
  },

  window: {
    async minimize(): Promise<void> {
      await invokeWindow({ action: "minimize" });
    },
    async maximize(): Promise<void> {
      await invokeWindow({ action: "maximize" });
    },
    async unmaximize(): Promise<void> {
      await invokeWindow({ action: "unmaximize" });
    },
    async close(): Promise<void> {
      await invokeWindow({ action: "close" });
    },
    async isMaximized(): Promise<boolean> {
      const res = await invokeWindow({ action: "isMaximized" });
      return res.isMaximized === true;
    },
    async setTheme(theme: ResolvedTheme): Promise<void> {
      await invokeWindow({ action: "setTheme", theme });
    },
    async zoomIn(): Promise<number> {
      const res = await invokeWindow({ action: "zoomIn" });
      return res.zoomLevel ?? 0;
    },
    async zoomOut(): Promise<number> {
      const res = await invokeWindow({ action: "zoomOut" });
      return res.zoomLevel ?? 0;
    },
    async resetZoom(): Promise<number> {
      const res = await invokeWindow({ action: "resetZoom" });
      return res.zoomLevel ?? 0;
    },
  },
};

contextBridge.exposeInMainWorld("zenshiBridge", zenshiBridge);
