import type { DesktopRpcMap } from "../../shared/contracts.js";

type Config = Readonly<Record<string, unknown>>;
type SaveResult = DesktopRpcMap["plugins.setConfig"]["result"];
export type PluginSaveState = "idle" | "saving" | "saved" | "error";
export const CONFIG_SAVE_TIMEOUT_MS = 15_000;

type ConfigMessage =
  | { type: "zenshi:plugin-settings:setConfigResult"; callId: string; ok: true; config: Config }
  | { type: "zenshi:plugin-settings:setConfigResult"; callId: string; ok: false; error: string }
  | { type: "zenshi:plugin-settings:configUpdated"; config: Config; callId?: string };

/** One queue per mounted settings page. Each caller gets its own acknowledgement,
 * but only the latest edit can replace the form or publish a change. */
export function createPluginConfigSaver(options: {
  pluginId: string;
  write: (patch: Config) => Promise<SaveResult>;
  setState: (state: PluginSaveState) => void;
  setConfig: (config: Config) => void;
  post: (message: ConfigMessage) => void;
}) {
  let disposed = false;
  let generation = 0;
  let queued: Config = {};
  let failed: Config | null = null;
  let tail = Promise.resolve();
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let badge: ReturnType<typeof setTimeout> | undefined;
  let cancelWrite: (() => void) | undefined;

  function submit(patch: Config, callId?: string, debounceMs = 0) {
    if (disposed) return;
    clearTimeout(debounce);
    clearTimeout(badge);
    const revision = ++generation;
    queued = { ...queued, ...patch };
    options.setState("saving");

    function flush() {
      const changes = queued;
      queued = {};
      const deadline = Date.now() + CONFIG_SAVE_TIMEOUT_MS;
      async function run() {
        if (disposed) return;
        const pending = { ...failed, ...changes };
        let timer: ReturnType<typeof setTimeout> | undefined;
        let result: SaveResult;
        try {
          const remaining = deadline - Date.now();
          const timeout = new Error("Plugin settings save timed out");
          if (remaining <= 0) throw timeout;
          const expired = new Promise<never>((_, reject) => {
            cancelWrite = () => reject(timeout);
            timer = setTimeout(cancelWrite, remaining);
          });
          result = await Promise.race([options.write(pending), expired]);
          if (result.ok !== true || result.pluginId !== options.pluginId || !result.config) {
            throw new Error("Plugin settings were not saved");
          }
        } catch (error) {
          if (disposed) return;
          failed = pending;
          if (callId) {
            options.post({
              type: "zenshi:plugin-settings:setConfigResult",
              callId,
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            });
          }
          if (revision === generation) options.setState("error");
          return;
        } finally {
          clearTimeout(timer);
          cancelWrite = undefined;
        }
        if (disposed) return;
        failed = null;
        const { config } = result;
        if (callId) {
          options.post({ type: "zenshi:plugin-settings:setConfigResult", callId, ok: true, config });
        }
        if (revision !== generation) return;
        options.setConfig(config);
        options.post({ type: "zenshi:plugin-settings:configUpdated", config, callId });
        options.setState("saved");
        badge = setTimeout(() => options.setState("idle"), 1800);
      }
      tail = tail.then(run, run);
    }
    if (debounceMs > 0) debounce = setTimeout(flush, debounceMs);
    else flush();
  }

  return {
    submit,
    retry() {
      if (failed) submit({});
    },
    dispose() {
      disposed = true;
      clearTimeout(debounce);
      clearTimeout(badge);
      cancelWrite?.();
    },
  };
}
