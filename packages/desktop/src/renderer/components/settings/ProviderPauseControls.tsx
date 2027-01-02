import { useEffect, useId, useReducer, useRef, useState, type ReactNode } from "react";
import { Check, Pause, Play } from "lucide-react";
import type { ProviderKeyEntry } from "../../../shared/contracts.js";
import { isRoutingPaused } from "../../../shared/provider-defaults.js";
import { useI18n } from "../../lib/i18n.js";
import { maskApiKey } from "./provider-connection.js";
import { keyPauseSummary, nextPauseTick, pauseDeadline, pauseRemaining } from "./provider-pause.js";

const focus = "outline-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]";
const action = `inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg ${focus}`;
const check = `h-3.5 w-3.5 shrink-0 accent-[var(--zenshi-fg)] ${focus}`;
const badge = "max-w-full truncate rounded-full px-2 py-0.5 text-[11px] tabular-nums text-zenshi-fg-secondary shadow-[inset_0_0_0_1px_var(--zenshi-border)]";

interface PauseState {
  readonly pausedUntil?: number;
  readonly entries: readonly ProviderKeyEntry[];
}

// No global settings refresh, and no timer for unpaused or manual-only groups.
function usePauseClock({ pausedUntil, entries }: PauseState) {
  const [, refresh] = useReducer((tick: number) => tick + 1, 0);
  const now = Date.now();
  const next = nextPauseTick([pausedUntil, ...entries.map((key) => key.pausedUntil)], now);
  useEffect(() => {
    if (next === undefined) return;
    const timer = setTimeout(refresh, Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [next]);
  return now;
}

interface PauseActionProps {
  readonly target: string;
  readonly scope: "provider" | "key" | "bulk";
  readonly paused: boolean;
  readonly mixed?: boolean;
  readonly disabled?: boolean;
  readonly menuId?: string;
  readonly onChange: (until: number) => void;
}

function PauseAction({ target, scope, paused, mixed, disabled, menuId, onChange }: PauseActionProps) {
  const zh = useI18n().locale.startsWith("zh");
  const generated = useId();
  const id = menuId ?? generated;
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const pause = zh ? "暂停" : "Pause";
  const resume = zh ? "恢复" : "Resume";
  const apply = (duration: Parameters<typeof pauseDeadline>[0]) => {
    const until = pauseDeadline(duration);
    if (until === undefined) return;
    menu.current?.hidePopover();
    onChange(until);
  };
  const option = "flex h-7 w-full items-center rounded-md px-2 text-left outline-none hover:bg-[var(--zenshi-hover)] focus:bg-[var(--zenshi-fill-muted)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--zenshi-focus-ring)]";
  return (
    <>
      {paused ? (
        <button type="button" data-testid={`${scope}-resume-btn`} className={action}
          aria-label={`${resume} ${target}`} onClick={() => onChange(0)}>
          {scope === "provider" ? <Play className="h-3.5 w-3.5" aria-hidden="true" /> : null}{resume}
        </button>
      ) : null}
      {!paused || mixed ? (
        <>
          <button type="button" data-testid={`${scope}-pause-btn`} className={`${action} disabled:opacity-45`}
            aria-label={`${pause} ${target}`} popoverTarget={id} aria-expanded={open} disabled={disabled}>
            {scope === "provider" ? <Pause className="h-3.5 w-3.5" aria-hidden="true" /> : null}{pause}
          </button>
          {/* Top-layer popovers follow either invoker and escape the scrolling settings sheet. */}
          <div id={id} ref={menu} popover="auto" role="group" data-routing-pause="" aria-label={`${pause} ${target}`}
            onBeforeToggle={(event) => setOpen(event.newState === "open")}
            onToggle={(event) => {
              if (event.newState === "open") event.currentTarget.querySelector("button")?.focus({ preventScroll: true });
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") event.stopPropagation();
              if ((event.key !== "ArrowDown" && event.key !== "ArrowUp") || !(event.target instanceof HTMLButtonElement)) return;
              const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[type="button"]'));
              const index = buttons.indexOf(event.target);
              if (index < 0) return;
              event.preventDefault();
              buttons[(index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
            }}
            onPointerDown={(event) => event.stopPropagation()}
            className="fixed inset-auto m-1 max-h-full w-48 max-w-[calc(100vw-1rem)] overflow-y-auto overscroll-contain rounded-xl border border-zenshi-border-strong bg-zenshi-card p-1 text-xs tabular-nums text-zenshi-fg shadow-[var(--zenshi-shadow-md)] [position-area:bottom_span-left] [position-try-fallbacks:flip-block,flip-inline,flip-block_flip-inline] [position-try-order:most-height]">
            {open ? (
              <>
                <div className="truncate px-2 py-1 text-[11px] text-zenshi-muted">{pause} {target}</div>
                <button type="button" className={option} onClick={() => apply(15)}>{zh ? "15 分钟" : "15 minutes"}</button>
                <button type="button" className={option} onClick={() => apply(60)}>{zh ? "1 小时" : "1 hour"}</button>
                <button type="button" className={option} onClick={() => apply("tomorrow")}>{zh ? "到明天" : "Until tomorrow"}</button>
                <button type="button" className={option} onClick={() => apply("manual")}>{zh ? "直到手动恢复" : "Until resumed"}</button>
                <form className="mt-1 flex items-center gap-1 border-t border-zenshi-border px-1 pt-1"
                  onSubmit={(event) => {
                    event.preventDefault();
                    apply(Number(new FormData(event.currentTarget).get("minutes")));
                  }}>
                  <input type="number" name="minutes" min={1} step={1} required
                    aria-label={zh ? "自定义分钟数" : "Custom minutes"} placeholder={zh ? "自定义" : "Custom"}
                    className={`h-7 min-w-0 flex-1 rounded-md border border-zenshi-border bg-zenshi-bg px-2 tabular-nums ${focus}`} />
                  <span className="text-zenshi-muted">{zh ? "分钟" : "min"}</span>
                  <button className={action} type="submit" aria-label={zh ? "确认暂停" : "Confirm pause"}>
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </form>
              </>
            ) : null}
          </div>
        </>
      ) : null}
    </>
  );
}

export function ProviderHeading({ name, expanded, enabled, hasApiKey, entries, pausedUntil, onToggle, onPause, children }: PauseState & {
  readonly name: string;
  readonly expanded: boolean;
  readonly enabled: boolean;
  readonly hasApiKey: boolean;
  readonly onToggle: () => void;
  readonly onPause: (until: number) => void;
  readonly children: ReactNode;
}) {
  const { locale, t } = useI18n();
  const zh = locale.startsWith("zh");
  const now = usePauseClock({ pausedUntil, entries });
  const paused = isRoutingPaused(pausedUntil, now);
  const pauseLabel = (compact: boolean) => paused
    ? `${zh ? "已暂停" : "Paused"} · ${pauseRemaining(pausedUntil!, now, zh, compact)}`
    : keyPauseSummary(entries, now, zh, compact);
  const summary = pauseLabel(false);
  const compactSummary = pauseLabel(true);
  const connection = hasApiKey ? t("settings.models.connectedBadge") : t("settings.models.missingKeyBadge");
  return (
    <>
      <button type="button" onClick={onToggle} aria-expanded={expanded}
        className={`mr-auto flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-md text-left ${focus}`}>
        {children}
        {summary ? <span className={badge} data-testid="provider-pause-status" title={summary}>
          <span className="@max-[31rem]/provider:hidden">{summary}</span>
          <span className="hidden @max-[31rem]/provider:inline">{compactSummary}</span>
        </span> : (
          <>
            <span title={connection} aria-label={connection} className={`h-2 w-2 shrink-0 rounded-full ${
              !enabled ? "bg-zenshi-muted" : hasApiKey ? "bg-zenshi-success" : "bg-zenshi-warning"
            }`} />
            {expanded ? <span className={`shrink-0 text-[11px] ${hasApiKey ? "text-zenshi-success" : "text-zenshi-warning"}`}>{connection}</span> : null}
            {entries.length > 1 ? (
              <span className="shrink-0 rounded-full bg-[var(--zenshi-fill-subtle)] px-2 py-0.5 text-[11px] tabular-nums text-zenshi-muted">
                {t("settings.models.keysCount", { count: entries.length })}
              </span>
            ) : null}
          </>
        )}
      </button>
      <PauseAction target={name} scope="provider" paused={paused} onChange={onPause} />
    </>
  );
}

type PauseKeys = (ids: readonly string[], until: number) => void;

function KeySelection({ entries, now, onPause, done }: {
  readonly entries: readonly ProviderKeyEntry[];
  readonly now: number;
  readonly onPause: PauseKeys;
  readonly done: () => void;
}) {
  const { t, locale } = useI18n();
  const zh = locale.startsWith("zh");
  const [selection, setSelection] = useState<ReadonlySet<string>>(() => new Set());
  const [query, setQuery] = useState("");
  const selected = entries.filter((entry) => selection.has(entry.id));
  const pausedCount = selected.filter((entry) => isRoutingPaused(entry.pausedUntil, now)).length;
  const selectedLabel = zh ? `已选 ${selected.length} 个 Key` : `${selected.length} selected`;
  const searchable = entries.length > 9;
  const words = searchable ? query.trim().toLowerCase().split(/\s+/) : [];
  const rows = entries.filter((key) => words.every((word) => `${key.note ?? ""} ${key.keyMasked ?? ""}`.toLowerCase().includes(word)));
  const checked = rows.filter((entry) => selection.has(entry.id)).length;
  const select = (keys: readonly ProviderKeyEntry[], value: boolean) => setSelection((prev) => {
    const next = new Set(prev);
    for (const key of keys) value ? next.add(key.id) : next.delete(key.id);
    return next;
  });
  return (
    <div data-testid="provider-key-selection" className="divide-y divide-zenshi-border text-xs"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        if (query) setQuery("");
        else done();
      }}>
      {searchable ? <input type="search" autoFocus value={query} onChange={(event) => setQuery(event.currentTarget.value)}
        placeholder={zh ? "搜索 Key" : "Find a key"} aria-label={zh ? "搜索 Key" : "Find a key"}
        className={`mb-1 h-7 w-full rounded-md border border-zenshi-border bg-zenshi-bg px-2 ${focus}`} /> : null}
      <div className="flex min-h-8 flex-wrap items-center gap-x-2.5 gap-y-1.5 py-1 pl-3 pr-1.5">
        <label className="inline-flex items-center gap-1.5">
          <input type="checkbox" className={check} autoFocus={!searchable} disabled={!rows.length}
            ref={(node) => { if (node) node.indeterminate = checked > 0 && checked < rows.length; }}
            checked={checked > 0 && checked === rows.length} onChange={(event) => select(rows, event.currentTarget.checked)} />
          {t("settings.selectAll")}
        </label>
        <span role="status" className="mr-auto whitespace-nowrap tabular-nums text-zenshi-muted">{selected.length ? selectedLabel : ""}</span>
        <PauseAction scope="bulk" target={selectedLabel} paused={pausedCount > 0} mixed={pausedCount < selected.length}
          disabled={!selected.length} onChange={(until) => {
            onPause(selected.map((key) => key.id), until);
            done();
          }} />
        <button type="button" className={action} data-testid="provider-key-select-done" onClick={done}>{zh ? "完成" : "Done"}</button>
      </div>
      {rows.map((entry, index) => (
        <label data-testid="provider-key-row" key={entry.id} className="flex min-h-8 items-center gap-2 px-3 py-1.5 hover:bg-[var(--zenshi-hover)]">
          <input type="checkbox" className={check} checked={selection.has(entry.id)}
            aria-label={`${zh ? "选择" : "Select"} Key ${index + 1}`} onChange={(event) => select([entry], event.currentTarget.checked)} />
          <span className="mr-auto truncate">{entry.note || entry.keyMasked || maskApiKey(entry.key ?? "")}</span>
          {entry.note ? <span className="truncate font-mono text-zenshi-muted">{entry.keyMasked}</span> : null}
          {isRoutingPaused(entry.pausedUntil, now) ? <span className={badge}>
            {zh ? "已暂停" : "Paused"} · {pauseRemaining(entry.pausedUntil!, now, zh)}
          </span> : null}
          {entry.enabled === false ? <span className="text-zenshi-muted">{zh ? "已停用" : "Disabled"}</span> : null}
        </label>
      ))}
      {!rows.length ? <div className="px-3 py-2 text-zenshi-muted">{zh ? "没有匹配的 Key" : "No matching keys"}</div> : null}
    </div>
  );
}

export function ProviderKeyRows({ entries, pausedUntil, modeToggle, onPause, children }: PauseState & {
  readonly modeToggle: ReactNode;
  readonly onPause: PauseKeys;
  readonly children: (entry: ProviderKeyEntry, actions: ReactNode) => ReactNode;
}) {
  const { t, locale } = useI18n();
  const zh = locale.startsWith("zh");
  const now = usePauseClock({ entries, pausedUntil });
  const providerPaused = isRoutingPaused(pausedUntil, now);
  const [selecting, setSelecting] = useState(false);
  const selectButton = useRef<HTMLButtonElement>(null);
  const prefix = useId();
  const count = providerPaused ? 0 : entries.filter((key) => key.enabled !== false && !isRoutingPaused(key.pausedUntil, now)).length;
  if (selecting) return <KeySelection entries={entries} now={now} onPause={onPause} done={() => {
    setSelecting(false);
    requestAnimationFrame(() => selectButton.current?.focus({ preventScroll: true }));
  }} />;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium tabular-nums text-zenshi-muted">
        <span className="mr-auto">{t("settings.models.keyPoolLabel")}{entries.length ? ` (${count}/${entries.length})` : ""}</span>
        {modeToggle}
        {entries.length > 1 ? (
          <button type="button" className={action} ref={selectButton} data-testid="provider-key-select-btn" onClick={() => setSelecting(true)}>
            {zh ? "选择" : "Select"}
          </button>
        ) : null}
      </div>
      {entries.map((entry, index) => {
        const paused = isRoutingPaused(entry.pausedUntil, now);
        const muted = paused || providerPaused;
        const target = `Key ${index + 1}`;
        const menuId = `${prefix}-${index}`;
        const title = `${paused ? (zh ? "恢复" : "Resume") : (zh ? "暂停" : "Pause")} ${target}`;
        return (
          <div key={entry.id} data-testid="provider-key-row" data-paused={muted}
            className="flex flex-wrap items-center gap-2 rounded-md border border-zenshi-border bg-zenshi-bg px-3 py-1.5 text-xs data-[paused=true]:bg-[var(--zenshi-fill-subtle)] data-[paused=true]:text-zenshi-muted">
            <button type="button" title={title} aria-label={title} popoverTarget={paused ? undefined : menuId}
              onClick={paused ? () => onPause([entry.id], 0) : undefined}
              className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full hover:ring-1 hover:ring-zenshi-fg ${focus} ${
                !muted && entry.enabled !== false ? "bg-[var(--zenshi-success-soft)] text-zenshi-success" : "bg-[var(--zenshi-fill-subtle)] text-zenshi-muted"
              }`}>
              {muted ? <Pause className="h-2.5 w-2.5" aria-hidden="true" /> : <Check className="h-2.5 w-2.5" aria-hidden="true" />}
            </button>
            <span className={`font-mono text-xs tabular-nums ${entry.enabled === false ? "text-zenshi-muted line-through" : muted ? "text-zenshi-muted" : "text-zenshi-fg"}`}>
              {entry.keyMasked || maskApiKey(entry.key ?? "")}
            </span>
            {children(entry, <>
              {paused ? <span className={badge}>{zh ? "已暂停" : "Paused"} · {pauseRemaining(entry.pausedUntil!, now, zh)}</span> : null}
              <PauseAction target={target} scope="key" menuId={menuId} paused={paused} onChange={(until) => onPause([entry.id], until)} />
            </>)}
          </div>
        );
      })}
    </>
  );
}
