import React, { useState } from "react";
import { ChevronDown, ChevronRight, Plus, X } from "lucide-react";
import type { ModelEndpointConfig, ProviderKeyEntry } from "../../../shared/contracts.js";
import { useI18n } from "../../lib/i18n.js";
import { modelOverride, putHeader, toggleAllowedModel, type KeyConnectionPatch, type ProviderDefaults } from "./provider-connection.js";

const fieldClass = "h-8 w-full min-w-0 rounded-md border border-zenshi-border-strong bg-zenshi-card px-2 font-mono text-xs tabular-nums text-zenshi-fg";
const focusClass = "outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]";

function LimitInput({ value, placeholder, onCommit, label, compact }: {
  value?: number;
  placeholder: string;
  onCommit: (value: number | undefined) => void;
  label: string;
  compact?: boolean;
}) {
  return (
    <input
      key={value ?? "default"}
      aria-label={label}
      type="number"
      min={1}
      step={1}
      defaultValue={value ?? ""}
      placeholder={placeholder}
      onKeyDown={(event) => {
        if (event.key === "Escape") event.currentTarget.value = String(value ?? "");
        if (event.key === "Enter" || event.key === "Escape") {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
      onBlur={({ currentTarget: input }) => {
        const next = input.value === "" ? undefined : input.valueAsNumber;
        if (input.validity.badInput || (next !== undefined && (!Number.isSafeInteger(next) || next < 1))) {
          input.value = String(value ?? "");
        } else if (next !== value) onCommit(next);
      }}
      className={compact ? "h-6 w-16 rounded border border-zenshi-border bg-zenshi-bg px-1 text-center text-[11px] tabular-nums text-zenshi-fg" : fieldClass}
    />
  );
}

export function ModelConcurrencyInput({ endpoint, defaults, onCommit }: {
  endpoint: ModelEndpointConfig;
  defaults: ProviderDefaults;
  onCommit: (value: number | undefined) => void;
}) {
  const { locale, t } = useI18n();
  const zh = locale.startsWith("zh");
  const override = modelOverride(endpoint, defaults);
  const inherited = override === undefined;
  const state = inherited ? (zh ? "继承" : "Inherited") : (zh ? "独立" : "Custom");
  return (
    <label
      data-testid="model-max-concurrency"
      data-inherited={inherited}
      title={zh ? "留空继承供应商默认值。此模型的所有密钥共享上限。" : "Leave blank to inherit. This limit covers all keys for this model."}
      className="inline-flex items-center gap-1 text-[11px] text-zenshi-muted"
    >
      <span>{zh ? "并发" : "Concurrency"}</span>
      <LimitInput
        compact
        label={`${endpoint.model} ${t("settings.models.maxConcurrency")} · ${state}`}
        value={override}
        placeholder={String(defaults.maxConcurrency ?? "∞")}
        onCommit={onCommit}
      />
      <span className={inherited ? "text-zenshi-muted" : "font-medium text-zenshi-fg"}>{state}</span>
    </label>
  );
}

export function AllowedModelOptions({ models, allowed, onChange }: {
  models: readonly string[];
  allowed?: readonly string[];
  onChange: (ids: readonly string[] | undefined) => void;
}) {
  const zh = useI18n().locale.startsWith("zh");
  const [query, setQuery] = useState("");
  const ids = [...new Set([...models, ...(allowed ?? [])])];
  const selected = new Set(allowed ?? models);
  const filter = ids.length > 8 ? query.trim().toLowerCase() : "";
  const visible = ids.filter((id) => id.toLowerCase().includes(filter));
  const checkClass = `h-3.5 w-3.5 shrink-0 accent-[var(--zenshi-primary)] ${focusClass}`;
  return (
    <fieldset className="w-full min-w-0 basis-full space-y-1.5 border-t border-zenshi-border pt-2 text-xs text-zenshi-fg-secondary">
      <legend className="sr-only">{zh ? "允许的模型" : "Allowed models"}</legend>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex min-h-6 cursor-pointer items-center gap-2 font-medium text-zenshi-fg">
          <input type="checkbox" className={checkClass} checked={allowed === undefined}
            onChange={(event) => onChange(event.currentTarget.checked ? undefined : [...models])} />
          {zh ? "全部模型（含后续新增）" : "All models, including future models"}
        </label>
        <button type="button" disabled={allowed?.length === 0} onClick={() => onChange([])}
          className={`h-6 rounded px-1 text-zenshi-muted hover:text-zenshi-fg disabled:opacity-45 ${focusClass}`}>
          {zh ? "清空" : "Clear"}
        </button>
      </div>
      {ids.length > 8 ? (
        <input type="search" aria-label={zh ? "搜索模型" : "Search models"} placeholder={zh ? "搜索模型" : "Search models"}
          value={query} onChange={(event) => setQuery(event.currentTarget.value)} className={`${fieldClass} ${focusClass}`} />
      ) : null}
      <div className="max-h-44 overflow-y-auto">
        {visible.map((id) => (
          <label key={id} className="flex min-h-7 cursor-pointer items-center gap-2 rounded px-1 hover:bg-[var(--zenshi-hover)]">
            <input type="checkbox" className={checkClass} checked={selected.has(id)}
              onChange={() => onChange(toggleAllowedModel(models, allowed, id))} />
            <span className="truncate font-mono" title={id}>{id}</span>
          </label>
        ))}
        {!visible.length && filter ? <span className="text-zenshi-muted">{zh ? "没有匹配的模型" : "No matching models"}</span> : null}
      </div>
    </fieldset>
  );
}

export function ProviderConnectionEditor({ defaults, entry, models = [], dialect, onPatch }: {
  defaults: ProviderDefaults;
  entry?: ProviderKeyEntry;
  models?: readonly string[];
  dialect: ModelEndpointConfig["dialect"];
  onPatch: (patch: KeyConnectionPatch) => void;
}) {
  const { t, locale } = useI18n();
  const zh = locale.startsWith("zh");
  const [panel, setPanel] = useState<"connection" | "models">();
  const open = panel === "connection";
  const modelsOpen = panel === "models";
  const ModelArrow = modelsOpen ? ChevronDown : ChevronRight;
  const allowed = entry?.allowedModels;
  const summary = allowed === undefined ? (zh ? "全部" : "All")
    : allowed.length === 0 ? (zh ? "无" : "None") : (zh ? `已选 ${allowed.length}` : `${allowed.length} selected`);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const current = entry ?? defaults;
  const headers = current.headers ?? {};
  const ownNames = new Set(Object.keys(headers).map((key) => key.toLowerCase()));
  const inheritedHeaders = entry ? Object.keys(defaults.headers ?? {}).filter((key) => !ownNames.has(key.toLowerCase())) : [];
  const limits = [
    ["maxConcurrency", t("settings.models.maxConcurrency")],
    ["requestsPerMinute", t("settings.models.rpmLimit")],
    ["minIntervalMs", zh ? "最小请求间隔 (ms)" : "Minimum interval (ms)"],
  ] as const;
  const custom = Boolean(ownNames.size || current.proxyUrl || limits.some(([field]) => current[field] !== undefined));
  const inheritLabel = zh ? "继承" : "Inherited";
  const canAdd = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name.trim()) &&
    name.trim().toLowerCase() !== "__proto__" && !/[\x00-\x08\x0a-\x1f\x7f]/.test(value);
  const addHeader = () => {
    if (!canAdd) return;
    onPatch({ headers: putHeader(headers, name.trim(), value.trim()) });
    setName("");
    setValue("");
  };
  const Arrow = open ? ChevronDown : ChevronRight;
  return (
    <>
      {entry ? (
        <button type="button" data-testid="key-allowed-models" aria-expanded={modelsOpen}
          onClick={() => setPanel(modelsOpen ? undefined : "models")}
          className={`inline-flex h-6 items-center gap-1 rounded text-[11px] font-medium text-zenshi-muted hover:text-zenshi-fg ${focusClass}`}>
          <ModelArrow className="h-3.5 w-3.5" aria-hidden="true" />
          <span className={allowed === undefined ? "" : "text-zenshi-fg"}>{zh ? "允许的模型" : "Allowed models"} · {summary}</span>
        </button>
      ) : null}
      <button
        type="button"
        data-testid={entry ? "key-advanced-conn" : "provider-advanced-conn"}
        aria-expanded={open}
        onClick={() => setPanel(open ? undefined : "connection")}
        className={`inline-flex h-6 items-center gap-1 rounded text-[11px] font-medium text-zenshi-muted hover:text-zenshi-fg ${focusClass}`}
      >
        <Arrow className="h-3.5 w-3.5" aria-hidden="true" />
        {entry ? (
          <span className={custom ? "text-zenshi-fg" : ""}>
            {zh ? "连接" : "Connection"} · {custom ? (zh ? "已覆盖" : "Custom") : inheritLabel}
          </span>
        ) : t("settings.models.advancedConn")}
      </button>
      {entry && modelsOpen ? (
        <AllowedModelOptions models={models} allowed={allowed} onChange={(allowedModels) => onPatch({ allowedModels })} />
      ) : null}
      {open ? (
        <div className="w-full basis-full space-y-2.5 border-t border-zenshi-border pt-2.5 text-[11px] text-zenshi-fg-secondary">
          <p className="text-zenshi-muted">
            {entry
              ? zh ? "留空继承供应商设置。同名请求头以此密钥为准。" : "Blank fields inherit provider settings. Matching headers override the provider’s values."
              : zh ? "模型默认并发由该模型的所有密钥共享。密钥的独立上限同时生效。" : "Each model shares its limit across all keys. Individual key limits also apply."}
          </p>
          <div className="flex flex-wrap items-end gap-2">
            {!entry && (dialect === "anthropic-messages" || dialect === "gemini") ? (
              <label className="min-w-28 space-y-1">
                <span className="block">{t("settings.models.authMode")}</span>
                <select
                  value={defaults.authMode ?? "auto"}
                  onChange={(event) => onPatch({ authMode: event.target.value as ModelEndpointConfig["authMode"] })}
                  className={fieldClass}
                >
                  <option value="auto">auto</option>
                  <option value="api-key">x-api-key</option>
                  <option value="bearer">Bearer</option>
                  <option value="oauth">OAuth</option>
                </select>
              </label>
            ) : null}
            <label className="min-w-40 flex-1 space-y-1">
              <span className="block">{t("settings.models.proxyUrl")}</span>
              <input
                key={current.proxyUrl ?? ""}
                type="text"
                data-privacy="sensitive"
                defaultValue={current.proxyUrl ?? ""}
                onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
                onBlur={({ currentTarget: input }) => {
                  const proxyUrl = input.value.trim() || undefined;
                  if (proxyUrl === current.proxyUrl) return;
                  if (proxyUrl && proxyUrl !== "direct" && (!/^https?:\/\//i.test(proxyUrl) || !URL.canParse(proxyUrl))) {
                    input.value = current.proxyUrl ?? "";
                    return;
                  }
                  onPatch({ proxyUrl });
                }}
                placeholder={entry ? defaults.proxyUrl || inheritLabel : t("settings.models.proxyPlaceholder")}
                className={fieldClass}
              />
            </label>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {limits.map(([field, label]) => (
              <label key={field} className="min-w-0 space-y-1">
                <span className="block">{label}</span>
                <LimitInput
                  label={label}
                  value={current[field]}
                  placeholder={entry ? String(defaults[field] ?? inheritLabel) : t("settings.models.unlimitedPlaceholder")}
                  onCommit={(next) => onPatch({ [field]: next })}
                />
              </label>
            ))}
          </div>
          <div className="space-y-1.5">
            <span>{t("settings.models.customHeaders")}</span>
            {inheritedHeaders.length ? <div className="break-all text-zenshi-muted">{inheritLabel} · {inheritedHeaders.join(", ")}</div> : null}
            {Object.entries(headers).map(([key, header]) => (
              <div key={key} className="flex items-center gap-2 border-b border-zenshi-border font-mono">
                <span className="min-w-0 truncate text-zenshi-fg">{key}</span>
                <span data-privacy="sensitive" className="min-w-0 flex-1 truncate text-zenshi-muted">{header}</span>
                <button
                  type="button"
                  aria-label={`${zh ? "移除请求头" : "Remove header"} ${key}`}
                  onClick={() => {
                    const next = { ...headers };
                    delete next[key];
                    onPatch({ headers: next });
                  }}
                  className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-zenshi-muted hover:text-zenshi-danger ${focusClass}`}
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            ))}
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                aria-label={t("settings.models.headerKeyPlaceholder")}
                placeholder={t("settings.models.headerKeyPlaceholder")}
                value={name}
                onChange={(event) => setName(event.target.value)}
                className={`${fieldClass} flex-1 basis-28`}
              />
              <input
                aria-label={t("settings.models.headerValuePlaceholder")}
                placeholder={t("settings.models.headerValuePlaceholder")}
                data-privacy="sensitive"
                value={value}
                onChange={(event) => setValue(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addHeader(); } }}
                className={`${fieldClass} flex-1 basis-36`}
              />
              <button
                type="button"
                disabled={!canAdd}
                onClick={addHeader}
                className={`inline-flex h-8 items-center gap-1 rounded-md border border-zenshi-border bg-zenshi-card px-2 hover:bg-[var(--zenshi-hover)] disabled:opacity-45 ${focusClass}`}
              >
                <Plus className="h-3 w-3" aria-hidden="true" />
                {t("settings.models.addHeader")}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
