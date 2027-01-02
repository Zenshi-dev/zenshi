import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, ChevronUp, Eye, EyeOff, SlidersHorizontal } from "lucide-react";
import type { PluginSidebarTarget, PluginUiSlotContract } from "../../../shared/contracts.js";
import { useI18n } from "../../lib/i18n.js";
import { PluginActionIcon } from "../composer/Composer.js";

interface Preferences {
  order: string[];
  hidden: string[];
  collapsed: boolean;
}

function readPreferences(key: string): Preferences {
  const ids = (value: unknown) => Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  try {
    const value = JSON.parse(window.localStorage.getItem(key) ?? "{}");
    return { order: ids(value.order), hidden: ids(value.hidden), collapsed: value.collapsed === true };
  } catch {
    return { order: [], hidden: [], collapsed: false };
  }
}

export function sidebarEntries(slots: readonly PluginUiSlotContract[], location: PluginSidebarTarget["slot"], order: readonly string[]) {
  const rank = new Map(order.map((id, index) => [id, index]));
  return slots.filter((item) => item.slot === location && typeof item.id === "string" &&
    typeof item.pluginId === "string" && typeof item.label === "string" && item.label.trim())
    .sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) ||
      (a.order ?? a.priority ?? 0) - (b.order ?? b.priority ?? 0) || a.id.localeCompare(b.id));
}

export interface SidebarPluginProps {
  readonly pluginSlots?: readonly PluginUiSlotContract[];
  readonly globalPluginSlots?: readonly PluginUiSlotContract[];
  readonly pluginProjectId?: string;
  readonly onGlobalMenuChange?: (open: boolean) => void;
  readonly onPluginSlot?: (entry: PluginUiSlotContract, target: PluginSidebarTarget) => void;
}

const control = "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-40 outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40";

export function SidebarPluginSlots({ slots, target, onInvoke }: {
  readonly slots: readonly PluginUiSlotContract[];
  readonly target: PluginSidebarTarget;
  readonly onInvoke: NonNullable<SidebarPluginProps["onPluginSlot"]>;
}) {
  const { isZh } = useI18n();
  const key = `zenshi.plugin-slots.${target.slot}`;
  const [prefs, setPrefs] = useState(() => readPreferences(key));
  const [editing, setEditing] = useState(false);
  const entries = useMemo(() => sidebarEntries(slots, target.slot, prefs.order), [slots, target.slot, prefs.order]);
  if (!entries.length) return null;
  const save = (patch: Partial<Preferences>) => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    try { window.localStorage.setItem(key, JSON.stringify(next)); } catch { /* In-memory preferences still work. */ }
  };
  const move = (index: number, by: number) => {
    const order = entries.map((item) => item.id);
    order.splice(index + by, 0, ...order.splice(index, 1));
    save({ order });
  };
  const menu = target.slot === "sidebar.project.actions" || target.slot === "sidebar.session.actions";
  const manage = isZh ? "管理插件条目" : "Manage plugin entries";
  const Chevron = prefs.collapsed ? ChevronRight : ChevronDown;
  return (
    <div data-plugin-slot={target.slot} className={menu ? "max-w-64" : "min-w-0"}>
      <div className="flex items-center gap-1 px-1">
        <button type="button" aria-expanded={!prefs.collapsed} onClick={() => { setEditing(false); save({ collapsed: !prefs.collapsed }); }}
          className="flex h-7 min-w-0 flex-1 items-center gap-1 rounded-md px-1 text-xs text-zenshi-muted hover:text-zenshi-fg outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zenshi-primary/40">
          <Chevron className="h-3 w-3" aria-hidden="true" />{isZh ? "插件操作" : "Plugin actions"}
        </button>
        <button type="button" title={manage} aria-label={manage} aria-pressed={editing} className={control}
          onClick={() => { setEditing(!editing); if (prefs.collapsed) save({ collapsed: false }); }}>
          <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
      {!prefs.collapsed && <div className="max-h-[18vh] overflow-y-auto">
        {entries.map((entry, index) => {
          const hidden = prefs.hidden.includes(entry.id);
          if (hidden && !editing) return null;
          const icon = typeof entry.icon === "string" ? entry.icon : "plug";
          const title = typeof entry.tooltip === "string" && entry.tooltip.trim() ? entry.tooltip : entry.label;
          const Visibility = hidden ? EyeOff : Eye;
          const toggle = hidden ? (isZh ? "显示" : "Show") : (isZh ? "隐藏" : "Hide");
          const label = <><PluginActionIcon name={icon} className="h-4 w-4 shrink-0 text-zenshi-fg-secondary" /><span className="truncate">{entry.label}</span></>;
          return editing ? (
            <div key={entry.id} className="flex h-8 items-center gap-1 px-1 text-xs text-zenshi-fg-secondary">
              <span title={title} className="flex min-w-0 flex-1 items-center gap-2">{label}</span>
              <button type="button" className={control} disabled={!index} aria-label={`${isZh ? "上移" : "Move up"} ${entry.label}`} onClick={() => move(index, -1)}><ChevronUp className="h-4 w-4" /></button>
              <button type="button" className={control} disabled={index === entries.length - 1} aria-label={`${isZh ? "下移" : "Move down"} ${entry.label}`} onClick={() => move(index, 1)}><ChevronDown className="h-4 w-4" /></button>
              <button type="button" className={control} title={toggle} aria-label={`${toggle} ${entry.label}`} onClick={() => save({ hidden: hidden ? prefs.hidden.filter((id) => id !== entry.id) : [...prefs.hidden, entry.id] })}><Visibility className="h-3.5 w-3.5" /></button>
            </div>
          ) : (
            <button key={entry.id} type="button" title={title} role={menu ? "menuitem" : undefined}
              disabled={typeof entry.actionId !== "string" || !entry.actionId.trim()} onClick={() => onInvoke(entry, target)}
              className="flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-sm text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:text-zenshi-muted outline-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-zenshi-primary/40">
              {label}
            </button>
          );
        })}
      </div>}
    </div>
  );
}
