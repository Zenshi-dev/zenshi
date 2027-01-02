import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, RefreshCw, Search, X } from "lucide-react";
import type {
  PluginProviderSummaryContract,
  PluginSettingsFieldContract,
  PluginSettingsPageContract,
} from "../../../shared/contracts.js";
import type { ZenshiDesktopClient } from "../../lib/client.js";
import { useI18n } from "../../lib/i18n.js";
import {
  CONFIG_SAVE_TIMEOUT_MS,
  createPluginConfigSaver,
  type PluginSaveState,
} from "../../lib/plugin-config-save.js";
import { StudioSelect } from "../common/StudioSelect.js";

export interface PluginSettingsPanelProps {
  readonly page: PluginSettingsPageContract;
  readonly providers: readonly PluginProviderSummaryContract[];
  readonly client: ZenshiDesktopClient;
  readonly isZh: boolean;
  readonly onRefreshProviders?: () => void;
}

export function buildSandboxedSettingsHtml(
  rawHtml: string,
  initialConfig: Readonly<Record<string, unknown>>,
  providers: readonly PluginProviderSummaryContract[],
  initialDraft?: {
    readonly text: string;
    readonly selectionStart: number;
    readonly selectionEnd: number;
    readonly selectedText: string;
    readonly sessionId?: string;
    readonly version?: number;
  },
): string {
  const safeInit = JSON.stringify({
    config: initialConfig,
    providers,
    draft: initialDraft ?? {
      text: "",
      selectionStart: 0,
      selectionEnd: 0,
      selectedText: "",
      version: 0,
    },
  }).replace(/</g, "\\u003c");
  const bridgeScript = `<script>
(function(){
  var state = ${safeInit};
  var listeners = [];
  var draftListeners = [];
  var rpcSeq = 0;
  var pendingRpc = Object.create(null);
  var pendingDraft = Object.create(null);
  var pendingConfig = Object.create(null);
  var latestConfigCall, confirmedConfigCall;
  var confirmedConfigSeq = 0;
  window.zenshiPlugin = {
    getProviders: function(){ return Promise.resolve(state.providers.slice()); },
    getConfig: function(){ return Promise.resolve(Object.assign({}, state.config)); },
    setConfig: function(patch){
      var callId = "config-" + (++rpcSeq) + "-" + Date.now();
      latestConfigCall = callId;
      return new Promise(function(resolve, reject){
        var timer = setTimeout(function(){
          delete pendingConfig[callId];
          reject(new Error("Plugin settings save timed out"));
        }, ${CONFIG_SAVE_TIMEOUT_MS + 1000});
        pendingConfig[callId] = { resolve: resolve, reject: reject, timer: timer, seq: rpcSeq };
        try {
          parent.postMessage({ type: "zenshi:plugin-settings:setConfig", callId: callId, patch: patch || {} }, "*");
        } catch (error) {
          clearTimeout(timer);
          delete pendingConfig[callId];
          reject(error);
        }
      });
    },
    getDraft: function(){
      var callId = "draft-" + (++rpcSeq) + "-" + Date.now();
      return new Promise(function(resolve){
        pendingDraft[callId] = resolve;
        parent.postMessage({ type: "zenshi:plugin-settings:getDraft", callId: callId }, "*");
        setTimeout(function(){
          if (pendingDraft[callId]) {
            var res = pendingDraft[callId];
            delete pendingDraft[callId];
            res(Object.assign({}, state.draft));
          }
        }, 1200);
      });
    },
    applyDraft: function(directive){
      var callId = "apply-" + (++rpcSeq) + "-" + Date.now();
      return new Promise(function(resolve){
        pendingDraft[callId] = resolve;
        parent.postMessage({ type: "zenshi:plugin-settings:applyDraft", callId: callId, directive: directive || { action: "noop" } }, "*");
        setTimeout(function(){
          if (pendingDraft[callId]) {
            var res = pendingDraft[callId];
            delete pendingDraft[callId];
            res({ applied: false, reason: "timeout" });
          }
        }, 2000);
      });
    },
    onDraftChange: function(cb){
      if (typeof cb === "function") draftListeners.push(cb);
      return function(){
        var idx = draftListeners.indexOf(cb);
        if (idx >= 0) draftListeners.splice(idx, 1);
      };
    },
    toast: {
      show: function(toastOrMessage){
        var payload = typeof toastOrMessage === "string" ? { message: toastOrMessage } : (toastOrMessage || {});
        var id = payload.id || ("toast-" + (++rpcSeq) + "-" + Date.now());
        parent.postMessage({ type: "zenshi:plugin-settings:toast", action: "show", id: id, message: String(payload.message || ""), status: payload.status || "info", durationMs: payload.durationMs, dismissible: payload.dismissible }, "*");
        return id;
      },
      update: function(id, patch){
        var p = patch || {};
        parent.postMessage({ type: "zenshi:plugin-settings:toast", action: "update", id: String(id || ""), message: p.message, status: p.status, durationMs: p.durationMs, dismissible: p.dismissible }, "*");
        return true;
      },
      dismiss: function(id){
        parent.postMessage({ type: "zenshi:plugin-settings:toast", action: "dismiss", id: id }, "*");
        return true;
      }
    },
    call: function(method, payload){
      var callId = "rpc-" + (++rpcSeq) + "-" + Date.now();
      return new Promise(function(resolve, reject){
        pendingRpc[callId] = { resolve: resolve, reject: reject };
        parent.postMessage({ type: "zenshi:plugin-settings:rpcCall", callId: callId, method: String(method || ""), payload: payload }, "*");
      });
    },
    closePanel: function(){
      parent.postMessage({ type: "zenshi:plugin-settings:close" }, "*");
    },
    onConfigChange: function(cb){
      if (typeof cb === "function") listeners.push(cb);
      return function(){
        var idx = listeners.indexOf(cb);
        if (idx >= 0) listeners.splice(idx, 1);
      };
    }
  };
  window.addEventListener("message", function(ev){
    var msg = ev.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "zenshi:plugin-settings:setConfigResult" && ev.source === parent) {
      var save = pendingConfig[msg.callId];
      if (!save) return;
      clearTimeout(save.timer);
      delete pendingConfig[msg.callId];
      if (msg.ok !== true || !msg.config) {
        save.reject(new Error(msg.error || "Plugin settings were not saved"));
        return;
      }
      if (save.seq > confirmedConfigSeq) {
        confirmedConfigSeq = save.seq;
        confirmedConfigCall = msg.callId;
        state.config = Object.assign({}, msg.config);
      }
      save.resolve(Object.assign({}, msg.config));
    }
    if (msg.type === "zenshi:plugin-settings:configUpdated" && ev.source === parent && msg.config) {
      if (msg.callId && (msg.callId !== latestConfigCall || msg.callId !== confirmedConfigCall)) return;
      confirmedConfigCall = undefined;
      state.config = Object.assign({}, msg.config);
      for (var i = 0; i < listeners.length; i++) {
        try { listeners[i](Object.assign({}, state.config)); } catch (e) {}
      }
    }
    if (msg.type === "zenshi:plugin-settings:draftUpdated" && msg.draft) {
      state.draft = Object.assign({}, msg.draft);
      for (var j = 0; j < draftListeners.length; j++) {
        try { draftListeners[j](Object.assign({}, state.draft)); } catch (e) {}
      }
    }
    if (msg.type === "zenshi:plugin-settings:draftResult" && msg.callId && pendingDraft[msg.callId]) {
      var dResolve = pendingDraft[msg.callId];
      delete pendingDraft[msg.callId];
      if (msg.draft) state.draft = Object.assign({}, msg.draft);
      dResolve(Object.assign({}, state.draft));
    }
    if (msg.type === "zenshi:plugin-settings:applyDraftResult" && msg.callId && pendingDraft[msg.callId]) {
      var aResolve = pendingDraft[msg.callId];
      delete pendingDraft[msg.callId];
      aResolve(msg.result || { applied: false });
    }
    if (msg.type === "zenshi:plugin-settings:providersUpdated" && Array.isArray(msg.providers)) {
      state.providers = msg.providers.slice();
    }
    if (msg.type === "zenshi:plugin-settings:rpcResult" && msg.callId && pendingRpc[msg.callId]) {
      var entry = pendingRpc[msg.callId];
      delete pendingRpc[msg.callId];
      if (msg.ok) {
        entry.resolve(msg.value !== undefined ? msg.value : msg.result);
      } else {
        entry.reject(new Error(msg.error || "Plugin RPC call failed"));
      }
    }
  });
})();
</script>`;
  if (/<head[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<head([^>]*)>/i, `<head$1>${bridgeScript}`);
  }
  return `<!doctype html><html><head><meta charset="utf-8" />${bridgeScript}</head><body>${rawHtml}</body></html>`;
}

function usePluginConfig(client: ZenshiDesktopClient, pluginId: string, html: string | undefined, providers: readonly PluginProviderSummaryContract[]) {
  const [config, setConfig] = useState<Readonly<Record<string, unknown>>>({});
  const [ready, setReady] = useState(false);
  const [saveState, setSaveState] = useState<PluginSaveState>("idle");
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage({ type: "zenshi:plugin-settings:providersUpdated", providers }, "*");
  }, [providers]);
  const saver = useRef<ReturnType<typeof createPluginConfigSaver> | null>(null);

  useEffect(() => {
    let cancelled = false;
    setReady(false);
    setSaveState("idle");
    const current = createPluginConfigSaver({
      pluginId,
      write: (patch) => client.invoke("plugins.setConfig", { pluginId, patch }),
      setState: setSaveState,
      setConfig,
      post: (message) => iframeRef.current?.contentWindow?.postMessage(message, "*"),
    });
    saver.current = current;
    const onSave = (ev: MessageEvent) => {
      if (!iframeRef.current || ev.source !== iframeRef.current.contentWindow) return;
      const msg = ev.data;
      if (msg?.type !== "zenshi:plugin-settings:setConfig") return;
      if (msg.patch && typeof msg.patch === "object" && !Array.isArray(msg.patch)) {
        current.submit(msg.patch, typeof msg.callId === "string" ? msg.callId : undefined);
      }
    };
    if (html) window.addEventListener("message", onSave);
    void client.invoke("plugins.getConfig", { pluginId })
      .then((res) => {
        if (!cancelled) setConfig(res.config ?? {});
      })
      .catch(() => {
        if (!cancelled) setConfig({});
      })
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
      current.dispose();
      saver.current = null;
      window.removeEventListener("message", onSave);
    };
  }, [client, pluginId, html]);

  const updateField = (key: string, value: unknown, debounceMs = 0) => {
    setConfig((prev) => ({ ...prev, [key]: value }));
    saver.current?.submit({ [key]: value }, undefined, debounceMs);
  };
  return { config, ready, saveState, iframeRef, updateField, retry: () => saver.current?.retry() };
}

function PluginSaveStatus({
  state,
  isZh,
  retry,
}: {
  readonly state: PluginSaveState;
  readonly isZh: boolean;
  readonly retry: () => void;
}) {
  if (state === "idle") return null;
  if (state === "error") {
    return (
      <span role="alert" className="inline-flex shrink-0 items-center gap-1.5 text-xs text-zenshi-danger">
        {isZh ? "保存失败" : "Save failed"}
        <button
          type="button"
          onClick={retry}
          className="rounded px-1.5 py-1 text-xs text-zenshi-fg outline-none hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)]"
        >
          {isZh ? "重试" : "Retry"}
        </button>
      </span>
    );
  }
  return (
    <span role="status" className="inline-flex shrink-0 items-center gap-1 text-xs text-zenshi-muted">
      {state === "saved" ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : null}
      {state === "saving" ? (isZh ? "保存中..." : "Saving...") : (isZh ? "已保存" : "Saved")}
    </span>
  );
}

export function PluginSettingsPanel(props: PluginSettingsPanelProps) {
  return <PluginSettingsEditor key={JSON.stringify([props.page.pluginId, props.page.id])} {...props} />;
}

function PluginSettingsEditor({
  page,
  providers,
  client,
  isZh,
  onRefreshProviders,
}: PluginSettingsPanelProps) {
  const [providerSearch, setProviderSearch] = useState("");
  const { config, ready, saveState, iframeRef, updateField, retry } = usePluginConfig(
    client,
    page.pluginId,
    page.html,
    providers,
  );

  useEffect(() => {
    if (!page.html) return;
    const onMessage = (ev: MessageEvent) => {
      if (!iframeRef.current || ev.source !== iframeRef.current.contentWindow) return;
      const msg = ev.data as {
        readonly type?: string;
        readonly callId?: string;
        readonly method?: string;
        readonly payload?: unknown;
      } | null;
      if (
        msg?.type === "zenshi:plugin-settings:rpcCall" &&
        typeof msg.callId === "string" &&
        typeof msg.method === "string"
      ) {
        const callId = msg.callId;
        void client
          .invoke("plugin.rpcCall", {
            pluginId: page.pluginId,
            method: msg.method,
            ...(msg.payload !== undefined ? { payload: msg.payload } : {}),
          })
          .then((res) => {
            iframeRef.current?.contentWindow?.postMessage(
              {
                type: "zenshi:plugin-settings:rpcResult",
                callId,
                ok: res.ok,
                value: res.value !== undefined ? res.value : res.result,
                ...(res.error ? { error: res.error } : {}),
              },
              "*",
            );
          })
          .catch((err: unknown) => {
            iframeRef.current?.contentWindow?.postMessage(
              {
                type: "zenshi:plugin-settings:rpcResult",
                callId,
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              },
              "*",
            );
          });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [client, page.html, page.pluginId]);

  const filteredProviders = useMemo(() => {
    const q = providerSearch.trim().toLowerCase();
    if (!q) return providers;
    return providers.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.providerLabel?.toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        p.model.toLowerCase().includes(q) ||
        p.protocol.toLowerCase().includes(q),
    );
  }, [providerSearch, providers]);

  const sections = useMemo(() => {
    const fields = page.fields ?? [];
    const grouped = new Map<string, PluginSettingsFieldContract[]>();
    for (const f of fields) {
      const sec = f.section?.trim() || "";
      const list = grouped.get(sec) ?? [];
      list.push(f);
      grouped.set(sec, list);
    }
    return Array.from(grouped.entries());
  }, [page.fields]);

  // Keep the frame mounted during edits. Confirmed changes arrive through postMessage.
  const sandboxedHtml = useMemo(
    () => (ready && page.html ? buildSandboxedSettingsHtml(page.html, config, providers) : null),
    [page.html, ready],
  );

  if (!ready) {
    return (
      <div className="px-2 py-6 text-xs text-zenshi-muted">
        {isZh ? "正在加载插件配置..." : "Loading plugin settings..."}
      </div>
    );
  }

  return (
    <div className="space-y-4 px-2 pb-4" data-testid="plugin-settings-panel">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-zenshi-fg">{page.title}</h3>
          {page.description ? (
            <p className="mt-1 max-w-[65ch] text-xs leading-relaxed text-zenshi-muted">
              {page.description}
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <PluginSaveStatus state={saveState} isZh={isZh} retry={retry} />
          {onRefreshProviders ? (
            <button
              type="button"
              onClick={onRefreshProviders}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-zenshi-border px-2.5 text-xs text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              <span>{isZh ? "刷新供应商" : "Refresh providers"}</span>
            </button>
          ) : null}
        </div>
      </div>

      {sections.map(([sectionTitle, fields]) => (
        <div key={sectionTitle || "_default"} className="space-y-2">
          {sectionTitle ? (
            <div className="text-xs font-medium text-zenshi-fg-secondary">{sectionTitle}</div>
          ) : null}
          <div className="divide-y divide-zenshi-border rounded-lg border border-zenshi-border bg-zenshi-card">
            {fields.map((field) => {
              const rawVal =
                field.key in config ? config[field.key] : field.defaultValue;

              if (field.type === "provider-table") {
                const tableValue =
                  rawVal && typeof rawVal === "object" && !Array.isArray(rawVal)
                    ? (rawVal as Record<string, Record<string, unknown>>)
                    : {};
                const cols = field.columns ?? [
                  {
                    key: "enabled",
                    label: isZh ? "启用" : "Enabled",
                    type: "boolean" as const,
                    defaultValue: false,
                  },
                ];

                const updateProviderCell = (
                  providerId: string,
                  colKey: string,
                  nextCellVal: unknown,
                  debounceMs = 0,
                ) => {
                  const prevRow =
                    tableValue[providerId] && typeof tableValue[providerId] === "object"
                      ? tableValue[providerId]!
                      : {};
                  const nextTable = {
                    ...tableValue,
                    [providerId]: {
                      ...prevRow,
                      [colKey]: nextCellVal,
                    },
                  };
                  updateField(field.key, nextTable, debounceMs);
                };

                return (
                  <div key={field.key} className="space-y-3 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-medium text-zenshi-fg">{field.label}</div>
                        {field.description ? (
                          <p className="mt-0.5 max-w-[65ch] text-xs text-zenshi-muted">
                            {field.description}
                          </p>
                        ) : null}
                      </div>
                      {providers.length > 3 ? (
                        <div className="relative w-52">
                          <Search
                            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zenshi-muted"
                            aria-hidden="true"
                          />
                          <input
                            type="text"
                            value={providerSearch}
                            onChange={(e) => setProviderSearch(e.target.value)}
                            placeholder={isZh ? "搜索供应商或模型..." : "Filter providers..."}
                            className="h-7 w-full rounded-md border border-zenshi-border bg-zenshi-bg pl-8 pr-2.5 text-xs text-zenshi-fg placeholder:text-zenshi-muted focus:border-zenshi-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40"
                          />
                        </div>
                      ) : null}
                    </div>

                    {filteredProviders.length === 0 ? (
                      <div className="py-4 text-xs text-zenshi-muted">
                        {providers.length === 0
                          ? isZh
                            ? "尚未配置任何模型供应商，请先在「设置 → 模型」中添加。"
                            : "No model providers configured yet. Add providers in Settings → Models."
                          : isZh
                            ? "没有匹配的供应商。"
                            : "No matching providers."}
                      </div>
                    ) : (
                      <div className="divide-y divide-zenshi-border border-t border-zenshi-border">
                        {filteredProviders.map((prov) => {
                          const row = tableValue[prov.id] ?? {};
                          return (
                            <div
                              key={prov.id}
                              className="flex flex-wrap items-center justify-between gap-3 py-3"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-xs font-medium text-zenshi-fg">
                                    {prov.name}{prov.providerLabel ? ` · ${prov.providerLabel}` : ""}
                                  </span>
                                  <span className="font-mono text-[11px] text-zenshi-muted">
                                    {prov.id}
                                  </span>
                                </div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[11px] text-zenshi-muted">
                                  <span>{prov.model}</span>
                                  <span>·</span>
                                  <span>{prov.protocol}</span>
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-3">
                                {cols.map((col) => {
                                  const cellVal =
                                    col.key in row ? row[col.key] : col.defaultValue;
                                  if (col.type === "boolean") {
                                    const checked = Boolean(cellVal);
                                    return (
                                      <label
                                        key={col.key}
                                        className="inline-flex items-center gap-2 text-xs text-zenshi-fg-secondary"
                                      >
                                        <span>{col.label}</span>
                                        <button
                                          type="button"
                                          role="switch"
                                          aria-checked={checked}
                                          aria-label={`${prov.name} ${col.label}`}
                                          onClick={() =>
                                            updateProviderCell(prov.id, col.key, !checked)
                                          }
                                          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full px-0.5 transition-colors duration-150 motion-reduce:transition-none ${
                                            checked
                                              ? "bg-zenshi-fg"
                                              : "bg-[var(--zenshi-switch-off-bg)]"
                                          }`}
                                        >
                                          <span
                                            className={`inline-block h-4 w-4 rounded-full bg-zenshi-bg transition-transform duration-150 motion-reduce:transition-none ${
                                              checked ? "translate-x-4" : "translate-x-0"
                                            }`}
                                          />
                                        </button>
                                      </label>
                                    );
                                  }
                                  if (col.type === "select" && col.options) {
                                    return (
                                      <div key={col.key} className="flex items-center gap-1.5">
                                        <span className="text-[11px] text-zenshi-muted">
                                          {col.label}
                                        </span>
                                        <StudioSelect<string>
                                          ariaLabel={`${prov.name} ${col.label}`}
                                          value={String(cellVal ?? col.options[0]?.value ?? "")}
                                          options={col.options.map((o) => ({
                                            value: o.value,
                                            label: o.label,
                                          }))}
                                          onChange={(val) =>
                                            updateProviderCell(prov.id, col.key, val)
                                          }
                                          className="w-36"
                                        />
                                      </div>
                                    );
                                  }
                                  if (col.type === "number") {
                                    return (
                                      <div key={col.key} className="flex items-center gap-1.5">
                                        <span className="text-[11px] text-zenshi-muted">
                                          {col.label}
                                        </span>
                                        <input
                                          type="number"
                                          value={cellVal !== undefined ? String(cellVal) : ""}
                                          placeholder={col.placeholder}
                                          onChange={(e) => {
                                            const n = Number(e.target.value);
                                            updateProviderCell(
                                              prov.id,
                                              col.key,
                                              Number.isFinite(n) ? n : undefined,
                                              250,
                                            );
                                          }}
                                          className="h-7 w-24 rounded-md border border-zenshi-border bg-zenshi-bg px-2 text-xs text-zenshi-fg focus:border-zenshi-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40"
                                        />
                                      </div>
                                    );
                                  }
                                  return (
                                    <div key={col.key} className="flex items-center gap-1.5">
                                      <span className="text-[11px] text-zenshi-muted">
                                        {col.label}
                                      </span>
                                      <input
                                        type="text"
                                        value={String(cellVal ?? "")}
                                        placeholder={col.placeholder}
                                        onChange={(e) =>
                                          updateProviderCell(prov.id, col.key, e.target.value, 250)
                                        }
                                        className="h-7 w-32 rounded-md border border-zenshi-border bg-zenshi-bg px-2 text-xs text-zenshi-fg placeholder:text-zenshi-muted focus:border-zenshi-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40"
                                      />
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              }

              if (field.type === "boolean") {
                const checked = Boolean(rawVal);
                return (
                  <div
                    key={field.key}
                    className="flex items-center justify-between gap-4 px-4 py-3.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium text-zenshi-fg">{field.label}</div>
                      {field.description ? (
                        <p className="mt-0.5 max-w-[65ch] text-xs text-zenshi-muted">
                          {field.description}
                        </p>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={checked}
                      aria-label={field.label}
                      onClick={() => updateField(field.key, !checked)}
                      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full px-0.5 transition-colors duration-150 motion-reduce:transition-none ${
                        checked ? "bg-zenshi-fg" : "bg-[var(--zenshi-switch-off-bg)]"
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 rounded-full bg-zenshi-bg transition-transform duration-150 motion-reduce:transition-none ${
                          checked ? "translate-x-4" : "translate-x-0"
                        }`}
                      />
                    </button>
                  </div>
                );
              }

              if (field.type === "select" && field.options) {
                return (
                  <div
                    key={field.key}
                    className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium text-zenshi-fg">{field.label}</div>
                      {field.description ? (
                        <p className="mt-0.5 max-w-[65ch] text-xs text-zenshi-muted">
                          {field.description}
                        </p>
                      ) : null}
                    </div>
                    <StudioSelect<string>
                      ariaLabel={field.label}
                      value={String(rawVal ?? field.options[0]?.value ?? "")}
                      options={field.options.map((o) => ({ value: o.value, label: o.label }))}
                      onChange={(val) => updateField(field.key, val)}
                      className="w-48"
                    />
                  </div>
                );
              }

              if (field.type === "multi-select" && field.options) {
                const selected = new Set(
                  Array.isArray(rawVal) ? rawVal.map((v) => String(v)) : [],
                );
                return (
                  <div key={field.key} className="space-y-2 px-4 py-3.5">
                    <div>
                      <div className="text-xs font-medium text-zenshi-fg">{field.label}</div>
                      {field.description ? (
                        <p className="mt-0.5 max-w-[65ch] text-xs text-zenshi-muted">
                          {field.description}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {field.options.map((opt) => {
                        const active = selected.has(opt.value);
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => {
                              const next = new Set(selected);
                              if (active) next.delete(opt.value);
                              else next.add(opt.value);
                              updateField(field.key, Array.from(next));
                            }}
                            className={`rounded-md border px-2.5 py-1 text-xs transition-colors duration-150 motion-reduce:transition-none ${
                              active
                                ? "border-zenshi-fg bg-zenshi-fg text-zenshi-bg"
                                : "border-zenshi-border bg-zenshi-bg text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)]"
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              }

              if (field.type === "number") {
                return (
                  <div
                    key={field.key}
                    className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium text-zenshi-fg">{field.label}</div>
                      {field.description ? (
                        <p className="mt-0.5 max-w-[65ch] text-xs text-zenshi-muted">
                          {field.description}
                        </p>
                      ) : null}
                    </div>
                    <input
                      type="number"
                      min={field.min}
                      max={field.max}
                      step={field.step}
                      value={rawVal !== undefined ? String(rawVal) : ""}
                      placeholder={field.placeholder}
                      onChange={(e) => {
                        const num = Number(e.target.value);
                        if (Number.isFinite(num)) {
                          updateField(field.key, num, 250);
                        }
                      }}
                      className="h-8 w-36 rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-xs text-zenshi-fg focus:border-zenshi-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40"
                    />
                  </div>
                );
              }

              return (
                <div
                  key={field.key}
                  className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium text-zenshi-fg">{field.label}</div>
                    {field.description ? (
                      <p className="mt-0.5 max-w-[65ch] text-xs text-zenshi-muted">
                        {field.description}
                      </p>
                    ) : null}
                  </div>
                  <input
                    type="text"
                    value={String(rawVal ?? "")}
                    placeholder={field.placeholder}
                    onChange={(e) => updateField(field.key, e.target.value, 250)}
                    className="h-8 w-56 rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-xs text-zenshi-fg placeholder:text-zenshi-muted focus:border-zenshi-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40"
                  />
                </div>
              );
            })}
          </div>
        </div>
      ))}

      {sandboxedHtml ? (
        <div className="overflow-hidden rounded-lg border border-zenshi-border bg-zenshi-card">
          <iframe
            ref={iframeRef}
            title={page.title}
            sandbox="allow-scripts"
            srcDoc={sandboxedHtml}
            className="h-[420px] w-full border-0 bg-transparent"
          />
        </div>
      ) : null}
    </div>
  );
}

export interface PluginDockModalDraftSnapshot {
  readonly text: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly selectedText: string;
  readonly sessionId?: string;
  readonly version?: number;
}

export interface PluginDockModalDraftDirective {
  readonly action:
    | "insert"
    | "replaceSelection"
    | "replaceAll"
    | "setCursor"
    | "openPanel"
    | "closePanel"
    | "noop";
  readonly text?: string;
  readonly cursor?: number;
  readonly expectedSessionId?: string;
  readonly expectedVersion?: number;
  readonly notice?: string;
}

export function normalizePluginDockDraftSnapshot(
  snapshot: PluginDockModalDraftSnapshot | undefined,
  fallbackSessionId?: string | null,
): PluginDockModalDraftSnapshot {
  const text = typeof snapshot?.text === "string" ? snapshot.text : "";
  const safeLen = text.length;
  const rawStart = snapshot?.selectionStart;
  const rawEnd = snapshot?.selectionEnd;
  const selectionStart =
    typeof rawStart === "number" && Number.isFinite(rawStart)
      ? Math.max(0, Math.min(safeLen, Math.floor(rawStart)))
      : safeLen;
  const selectionEnd =
    typeof rawEnd === "number" && Number.isFinite(rawEnd)
      ? Math.max(selectionStart, Math.min(safeLen, Math.floor(rawEnd)))
      : selectionStart;
  const resolvedSessionId =
    snapshot?.sessionId ?? (fallbackSessionId ? fallbackSessionId : undefined);
  const version =
    typeof snapshot?.version === "number" && Number.isFinite(snapshot.version)
      ? snapshot.version
      : 0;
  return {
    text,
    selectionStart,
    selectionEnd,
    selectedText: text.slice(selectionStart, selectionEnd),
    ...(resolvedSessionId ? { sessionId: resolvedSessionId } : {}),
    version,
  };
}

export interface PluginDockModalToastEvent {
  readonly action: "show" | "update" | "dismiss";
  readonly id?: string;
  readonly message?: string;
  readonly status?: "info" | "success" | "warning" | "error" | "loading";
  readonly durationMs?: number;
  readonly dismissible?: boolean;
}

export interface PluginDockModalProps {
  readonly open: boolean;
  readonly pluginId: string;
  readonly title: string;
  readonly html: string;
  readonly panelId?: string;
  readonly width?: number;
  readonly height?: number;
  readonly placement?: "modal" | "popover" | "drawer-right" | "composer-above";
  readonly closable?: boolean;
  readonly sessionId?: string | null;
  readonly globalSidebar?: boolean;
  readonly providers: readonly PluginProviderSummaryContract[];
  readonly client: ZenshiDesktopClient;
  readonly onGetDraft?: () => PluginDockModalDraftSnapshot;
  readonly onApplyDraft?: (
    directive: PluginDockModalDraftDirective,
  ) => { readonly applied: boolean; readonly reason?: string } | void;
  readonly onToast?: (event: PluginDockModalToastEvent) => void;
  readonly onClose: () => void;
}

export function PluginDockModal(props: PluginDockModalProps) {
  if (!props.open || typeof document === "undefined") return null;
  return <PluginDockContent key={JSON.stringify([props.pluginId, props.panelId])} {...props} />;
}

function PluginDockContent({
  pluginId,
  title,
  html,
  panelId,
  width,
  height,
  placement = "modal",
  closable = true,
  sessionId,
  globalSidebar,
  providers,
  client,
  onGetDraft,
  onApplyDraft,
  onToast,
  onClose,
}: PluginDockModalProps) {
  const { isZh } = useI18n();
  const { config, ready, saveState, iframeRef, retry } = usePluginConfig(client, pluginId, html, providers);
  const onGetDraftRef = useRef(onGetDraft);
  onGetDraftRef.current = onGetDraft;
  const onApplyDraftRef = useRef(onApplyDraft);
  onApplyDraftRef.current = onApplyDraft;
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && closable) {
        ev.preventDefault();
        onClose();
      }
    };
    const onMessage = (ev: MessageEvent) => {
      if (!iframeRef.current || ev.source !== iframeRef.current.contentWindow) return;
      const msg = ev.data as {
        readonly type?: string;
        readonly callId?: string;
        readonly method?: string;
        readonly payload?: unknown;
        readonly directive?: PluginDockModalDraftDirective;
        readonly action?: "show" | "update" | "dismiss";
        readonly id?: string;
        readonly message?: string;
        readonly status?: "info" | "success" | "warning" | "error" | "loading";
        readonly durationMs?: number;
        readonly dismissible?: boolean;
      } | null;
      if (!msg?.type) return;
      if (msg.type === "zenshi:plugin-settings:close") {
        onClose();
        return;
      }
      if (msg.type === "zenshi:plugin-settings:getDraft" && typeof msg.callId === "string") {
        const snapshot = normalizePluginDockDraftSnapshot(
          onGetDraftRef.current?.(),
          sessionId,
        );
        iframeRef.current?.contentWindow?.postMessage(
          {
            type: "zenshi:plugin-settings:draftResult",
            callId: msg.callId,
            draft: snapshot,
          },
          "*",
        );
        return;
      }
      if (msg.type === "zenshi:plugin-settings:applyDraft" && typeof msg.callId === "string") {
        const res =
          !msg.directive || typeof msg.directive !== "object"
            ? { applied: false, reason: "invalid_directive" }
            : onApplyDraftRef.current
              ? (onApplyDraftRef.current(msg.directive) ?? { applied: true })
              : { applied: false, reason: "Draft bridge unavailable" };
        iframeRef.current?.contentWindow?.postMessage(
          {
            type: "zenshi:plugin-settings:applyDraftResult",
            callId: msg.callId,
            result: res,
          },
          "*",
        );
        return;
      }
      if (msg.type === "zenshi:plugin-settings:toast" && msg.action) {
        onToastRef.current?.({
          action: msg.action,
          ...(msg.id !== undefined ? { id: msg.id } : {}),
          ...(msg.message !== undefined ? { message: msg.message } : {}),
          ...(msg.status !== undefined ? { status: msg.status } : {}),
          ...(msg.durationMs !== undefined ? { durationMs: msg.durationMs } : {}),
          ...(msg.dismissible !== undefined ? { dismissible: msg.dismissible } : {}),
        });
        return;
      }
      if (
        msg.type === "zenshi:plugin-settings:rpcCall" &&
        typeof msg.callId === "string" &&
        typeof msg.method === "string"
      ) {
        const callId = msg.callId;
        void client
          .invoke("plugin.rpcCall", {
            pluginId,
            method: msg.method,
            ...(msg.payload !== undefined ? { payload: msg.payload } : {}),
            ...(globalSidebar ? { globalSidebar: true } : sessionId ? { sessionId } : {}),
          })
          .then((res) => {
            iframeRef.current?.contentWindow?.postMessage(
              {
                type: "zenshi:plugin-settings:rpcResult",
                callId,
                ok: res.ok,
                value: res.value !== undefined ? res.value : res.result,
                ...(res.error ? { error: res.error } : {}),
              },
              "*",
            );
          })
          .catch((err: unknown) => {
            iframeRef.current?.contentWindow?.postMessage(
              {
                type: "zenshi:plugin-settings:rpcResult",
                callId,
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              },
              "*",
            );
          });
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("message", onMessage);
    };
  }, [client, closable, onClose, pluginId, sessionId, globalSidebar]);

  const sandboxedHtml = useMemo(
    () =>
      ready
        ? buildSandboxedSettingsHtml(
            html,
            config,
            providers,
            normalizePluginDockDraftSnapshot(onGetDraftRef.current?.(), sessionId),
          )
        : null,
    [ready, html],
  );

  const clampedWidth =
    typeof width === "number" && Number.isFinite(width)
      ? Math.max(320, Math.min(1200, Math.round(width)))
      : undefined;
  const clampedHeight =
    typeof height === "number" && Number.isFinite(height)
      ? Math.max(220, Math.min(820, Math.round(height)))
      : undefined;

  const isDrawer = placement === "drawer-right";
  const isPopover = placement === "popover" || placement === "composer-above";

  const backdropClass = isDrawer
    ? "fixed inset-0 z-50 flex items-stretch justify-end bg-zenshi-bg/40 backdrop-blur-xs"
    : isPopover
      ? "fixed inset-0 z-50 flex items-end justify-center bg-transparent p-4 pb-24"
      : "fixed inset-0 z-50 flex items-center justify-center bg-zenshi-bg/60 p-4 backdrop-blur-xs";

  const dialogClass = isDrawer
    ? "flex h-full w-full max-w-md flex-col overflow-hidden border-l border-zenshi-border bg-zenshi-card text-zenshi-fg"
    : "flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-zenshi-border bg-zenshi-card text-zenshi-fg";

  const iframeHeightStyle = isDrawer
    ? { height: "100%" }
    : clampedHeight
      ? { height: `${clampedHeight}px` }
      : undefined;

  return createPortal(
    <div
      data-testid="plugin-dock-modal-backdrop"
      data-panel-id={panelId}
      data-panel-placement={placement}
      className={backdropClass}
      onClick={(ev) => {
        if (closable && ev.target === ev.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-testid="plugin-dock-modal"
        className={dialogClass}
        style={{
          boxShadow: "var(--zenshi-shadow-lg)",
          ...(clampedWidth ? { maxWidth: `${clampedWidth}px` } : {}),
        }}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-zenshi-border px-4 py-3">
          <h2 className="mr-auto truncate pr-2 text-sm font-semibold text-zenshi-fg">{title}</h2>
          <PluginSaveStatus state={saveState} isZh={isZh} retry={retry} />
          {closable ? (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close plugin panel"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zenshi-muted outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          ) : null}
        </div>
        <div className="min-h-0 flex-1 overflow-hidden">
          {sandboxedHtml ? (
            <iframe
              ref={iframeRef}
              title={title}
              sandbox="allow-scripts"
              srcDoc={sandboxedHtml}
              style={iframeHeightStyle}
              className={
                isDrawer
                  ? "h-full w-full border-0 bg-transparent"
                  : "h-[520px] max-h-[calc(85vh-3.5rem)] w-full border-0 bg-transparent"
              }
            />
          ) : (
            <div className="px-4 py-6 text-xs text-zenshi-muted">Loading...</div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
