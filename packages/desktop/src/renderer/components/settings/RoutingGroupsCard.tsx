import { useState } from "react";
import { Check, Pin, Plus, RotateCcw, Trash2 } from "lucide-react";
import type {
  ModelEndpointConfig,
  RoutingGroupConfig,
  RoutingPoolConfig,
  RoutingRole,
  RoutingStrategy,
} from "../../../shared/contracts.js";
import { withoutRoutingMembers } from "../../../shared/routing-membership.js";
import { eligibleGroups } from "../../lib/delegation.js";
import { useI18n } from "../../lib/i18n.js";

export interface RoutingGroupsCardProps {
  readonly routing: RoutingPoolConfig;
  readonly endpoints: readonly ModelEndpointConfig[];
  readonly onCommitRouting: (next: RoutingPoolConfig) => Promise<void>;
  readonly onClearCooldown?: (endpointId: string) => Promise<void>;
}

const DEFAULT_NEW_STRATEGIES: readonly { readonly id: RoutingStrategy; readonly zh: string; readonly en: string }[] = [
  { id: "smart", zh: "智能分级", en: "Smart" },
  { id: "orchestrator", zh: "协同双模", en: "Orchestrator" },
  { id: "sequential", zh: "主备顺序", en: "Sequential" },
  { id: "fastest", zh: "极速优先", en: "Fastest" },
  { id: "cheapest", zh: "最低成本", en: "Cheapest" },
  { id: "pace-drain", zh: "到期耗尽", en: "Pace-Drain" },
  { id: "free-cheap", zh: "免费低价", en: "Free-Cheap" },
  { id: "manual", zh: "手动固定", en: "Manual Pin" },
];

const roles: readonly RoutingRole[] = ["main", "subagent", "coordinator", "worker"];

export function GroupFailoverSwitch({ group, onChange }: {
  readonly group: RoutingGroupConfig;
  readonly onChange: (enabled: boolean) => void;
}) {
  const { t } = useI18n();
  const enabled = group.enableFailover !== false;
  const label = t("settings.models.enableFailover");
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      aria-label={`${label} · ${group.label}`}
      title={t(enabled ? "settings.models.fallbackDesc" : "settings.models.failoverOff")}
      onClick={() => onChange(!enabled)}
      className="inline-flex h-7 shrink-0 items-center gap-2 rounded-md px-1 text-xs text-zenshi-fg-secondary outline-none hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
    >
      {label}
      <span aria-hidden="true" className={`inline-flex h-5 w-9 items-center rounded-full px-0.5 ${enabled ? "bg-zenshi-fg" : "bg-[var(--zenshi-switch-off-bg)]"}`}>
        <span className={`h-4 w-4 rounded-full bg-zenshi-bg motion-safe:transition-transform ${enabled ? "translate-x-4" : "translate-x-0"}`} />
      </span>
    </button>
  );
}

export function RoutingGroupsCard({
  routing,
  endpoints,
  onCommitRouting,
  onClearCooldown,
}: RoutingGroupsCardProps) {
  const { locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const [creating, setCreating] = useState(false);
  const [newLabel, setNewLabel] = useState("");
  const [newStrategy, setNewStrategy] = useState<RoutingStrategy>("smart");
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    const label = newLabel.trim();
    if (!label) return;
    const slug = label.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || `g-${Date.now().toString(36)}`;
    const groupId = routing.groups.some((g) => g.id === `group/${slug}`)
      ? `group/${slug}-${Date.now().toString(36).slice(-3)}`
      : `group/${slug}`;
    const created: RoutingGroupConfig = {
      id: groupId,
      label,
      strategy: newStrategy,
      enableFailover: true,
      endpointIds: endpoints.slice(0, 3).map((ep) => ep.id),
    };
    await onCommitRouting({
      ...routing,
      activeGroupId: groupId,
      groups: [...routing.groups, created],
    });
    setNewLabel("");
    setCreating(false);
    setEditingGroupId(groupId);
  };

  const handleDeleteGroup = async (groupId: string) => {
    if (routing.groups.length <= 1) return;
    const removed = new Set([groupId]);
    const alias = `group/${groupId}`;
    if (!routing.groups.some((g) => g.id === alias)) removed.add(alias);
    const nextGroups = routing.groups.filter((g) => g.id !== groupId)
      .map((g) => withoutRoutingMembers(g, removed));
    const nextActive = routing.activeGroupId === groupId ? nextGroups[0]!.id : routing.activeGroupId;
    await onCommitRouting({
      ...routing,
      activeGroupId: nextActive,
      groups: nextGroups,
    });
    if (editingGroupId === groupId) setEditingGroupId(null);
  };

  const toggleMember = async (group: RoutingGroupConfig, memberId: string) => {
    const exists = group.endpointIds.includes(memberId);
    const nextGroups = routing.groups.map((g) => {
      if (g.id !== group.id) return g;
      return exists ? withoutRoutingMembers(g, new Set([memberId]))
        : { ...g, endpointIds: [...g.endpointIds, memberId] };
    });
    await onCommitRouting({ ...routing, groups: nextGroups });
  };

  const togglePinMember = async (group: RoutingGroupConfig, endpointId: string) => {
    const nextPin = group.pinnedEndpointId === endpointId ? undefined : endpointId;
    const nextGroups = routing.groups.map((g) => {
      if (g.id !== group.id) return g;
      if (nextPin) {
        return { ...g, pinnedEndpointId: nextPin };
      }
      const { pinnedEndpointId: _drop, ...rest } = g;
      return rest;
    });
    await onCommitRouting({ ...routing, groups: nextGroups });
  };

  const mainGroups = eligibleGroups(routing.groups, endpoints, "main");
  const roleLabels = isZh
    ? { main: "主对话", subagent: "子代理", coordinator: "协调者", worker: "工作成员" }
    : { main: "Main", subagent: "Subagent", coordinator: "Coordinator", worker: "Worker" };
  const roleControls = (group: RoutingGroupConfig, member?: string) => {
    const allowed = (member ? group.memberRoles?.[member] : group.allowedRoles) ?? roles;
    return (
      <div className="flex flex-wrap items-center gap-2 text-[11px] text-zenshi-fg-secondary">
        {roles.map((role) => (
          <label key={role} className="inline-flex items-center gap-1">
            <input
              type="checkbox"
              checked={allowed.includes(role)}
              aria-label={`${member ?? group.label} · ${roleLabels[role]}`}
              onChange={(event) => {
                const next = event.target.checked ? [...allowed, role] : allowed.filter((r) => r !== role);
                const groups = routing.groups.map((item) => item.id !== group.id ? item : member
                  ? { ...item, memberRoles: { ...item.memberRoles, [member]: next } }
                  : { ...item, allowedRoles: next });
                const choices = eligibleGroups(groups, endpoints, "main");
                const activeGroupId = routing.activeGroupId === group.id && !choices.some((g) => g.id === group.id)
                  ? choices[0]?.id ?? routing.activeGroupId : routing.activeGroupId;
                void onCommitRouting({ ...routing, groups, activeGroupId });
              }}
            />
            {roleLabels[role]}
          </label>
        ))}
      </div>
    );
  };

  const coolingEndpoints = endpoints.filter((e) => e.health === "cooldown");

  return (
    <div
      data-testid="routing-groups-crud-card"
      className="space-y-3 rounded-xl border border-zenshi-border bg-zenshi-card px-4 py-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium text-zenshi-fg">
          {isZh ? "路由组与嵌套池" : "Routing Groups & Nested Pools"}
        </span>
        <div className="flex items-center gap-2">
          {coolingEndpoints.length > 0 && onClearCooldown ? (
            <button
              type="button"
              onClick={() => {
                for (const ep of coolingEndpoints) {
                  void onClearCooldown(ep.id);
                }
              }}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-zenshi-border bg-zenshi-bg px-2 text-[11px] text-zenshi-warning hover:bg-[var(--zenshi-hover)]"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              <span>
                {isZh ? `清除冷却 (${coolingEndpoints.length})` : `Reset cooldown (${coolingEndpoints.length})`}
              </span>
            </button>
          ) : null}
          <button
            type="button"
            data-testid="create-routing-group-btn"
            onClick={() => setCreating((v) => !v)}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-zenshi-border bg-zenshi-bg px-2.5 text-[11px] font-medium text-zenshi-fg hover:bg-[var(--zenshi-hover)]"
          >
            <Plus className="h-3 w-3" aria-hidden="true" />
            <span>{isZh ? "新建组" : "New Group"}</span>
          </button>
        </div>
      </div>

      {creating ? (
        <form
          onSubmit={(e) => void handleCreateGroup(e)}
          className="flex flex-wrap items-center gap-2 rounded-lg border border-zenshi-border-strong bg-zenshi-bg p-2.5 text-xs"
        >
          <input
            type="text"
            required
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            placeholder={isZh ? "如：日常编码主力 / Daily Coding" : "e.g. Daily Coding"}
            className="h-7 min-w-44 flex-1 rounded-md border border-zenshi-border-strong bg-zenshi-card px-2.5 text-xs text-zenshi-fg"
          />
          <select
            value={newStrategy}
            onChange={(e) => setNewStrategy(e.target.value as RoutingStrategy)}
            className="h-7 rounded-md border border-zenshi-border-strong bg-zenshi-card px-2 text-xs text-zenshi-fg"
          >
            {DEFAULT_NEW_STRATEGIES.map((s) => (
              <option key={s.id} value={s.id}>
                {isZh ? s.zh : s.en}
              </option>
            ))}
          </select>
          <button
            type="submit"
            className="inline-flex h-7 items-center rounded-md bg-zenshi-primary px-3 text-xs font-medium text-zenshi-primary-fg hover:opacity-90"
          >
            {isZh ? "创建" : "Create"}
          </button>
        </form>
      ) : null}

      <div className="divide-y divide-zenshi-border border-t border-zenshi-border">
        {routing.groups.map((grp) => {
          const isEditing = editingGroupId === grp.id;
          const isActive = routing.activeGroupId === grp.id;
          const otherGroups = routing.groups.filter((g) => g.id !== grp.id);
          return (
            <div key={grp.id} className="px-3 py-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={!mainGroups.some((g) => g.id === grp.id)}
                  onClick={() => void onCommitRouting({ ...routing, activeGroupId: grp.id })}
                  className="flex min-w-0 items-center gap-2 text-left"
                >
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      isActive ? "bg-zenshi-primary" : "bg-zenshi-border-strong"
                    }`}
                  />
                  <span className="truncate font-medium text-zenshi-fg">{grp.label}</span>
                  <span className="rounded-md bg-[var(--zenshi-fill-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-zenshi-muted">
                    {grp.strategy}
                  </span>
                  <span className="font-mono text-[11px] text-zenshi-muted">
                    {grp.endpointIds.length} {isZh ? "项" : "members"}
                  </span>
                </button>

                <div className="flex flex-wrap items-center gap-1">
                  <GroupFailoverSwitch
                    group={grp}
                    onChange={(enableFailover) => void onCommitRouting({
                      ...routing,
                      groups: routing.groups.map((g) => g.id === grp.id ? { ...g, enableFailover } : g),
                    })}
                  />
                  <button
                    type="button"
                    onClick={() => setEditingGroupId(isEditing ? null : grp.id)}
                    className="inline-flex h-6 items-center rounded-md px-2 text-[11px] text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                  >
                    {isEditing ? (isZh ? "收起" : "Done") : isZh ? "编排成员" : "Members"}
                  </button>
                  {routing.groups.length > 1 ? (
                    <button
                      type="button"
                      onClick={() => void handleDeleteGroup(grp.id)}
                      aria-label={`Delete ${grp.label}`}
                      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted hover:bg-[var(--zenshi-danger-soft)] hover:text-zenshi-danger"
                    >
                      <Trash2 className="h-3 w-3" aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              </div>

              {isEditing ? (
                <div className="mt-2.5 space-y-2 border-t border-zenshi-border pt-2.5">
                  <div className="flex flex-wrap items-center gap-3">
                    <span>{isZh ? "路由组可用角色" : "Group roles"}</span>
                    {roleControls(grp)}
                  </div>
                  {grp.strategy === "orchestrator" && endpoints.length > 0 ? (
                    <div
                      data-testid="orchestrator-pair-controls"
                      className="space-y-2"
                    >
                      <p className="max-w-[65ch] text-[11px] text-zenshi-muted">
                        {isZh
                          ? "复杂与规划回合走 Planner，简单、压缩与子智能体回合走 Executor。"
                          : "Complex and planning turns use the planner. Simple turns, compaction and subagents use the executor."}
                      </p>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <label className="space-y-1 text-[11px] text-zenshi-muted">
                        <span>{isZh ? "规划模型 (Planner)" : "Planner Model"}</span>
                        <select
                          value={grp.orchestratorEndpointId ?? ""}
                          onChange={(e) => {
                            const val = e.target.value || undefined;
                            void onCommitRouting({
                              ...routing,
                              groups: routing.groups.map((g) => {
                                if (g.id !== grp.id) return g;
                                if (val) return { ...g, orchestratorEndpointId: val };
                                const { orchestratorEndpointId: _drop, ...rest } = g;
                                return rest;
                              }),
                            });
                          }}
                          className="h-7 w-full rounded-md border border-zenshi-border-strong bg-zenshi-bg px-2 text-xs text-zenshi-fg"
                        >
                          <option value="">
                            {isZh ? "自动选择旗舰/推理节点" : "Auto (flagship/reasoning)"}
                          </option>
                          {endpoints.map((ep) => (
                            <option key={ep.id} value={ep.id}>
                              {ep.providerLabel
                                ? `${ep.label || ep.model} · ${ep.providerLabel}`
                                : ep.label || ep.model}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="space-y-1 text-[11px] text-zenshi-muted">
                        <span>{isZh ? "执行模型 (Executor)" : "Executor Model"}</span>
                        <select
                          value={grp.executorEndpointId ?? ""}
                          onChange={(e) => {
                            const val = e.target.value || undefined;
                            void onCommitRouting({
                              ...routing,
                              groups: routing.groups.map((g) => {
                                if (g.id !== grp.id) return g;
                                if (val) return { ...g, executorEndpointId: val };
                                const { executorEndpointId: _drop, ...rest } = g;
                                return rest;
                              }),
                            });
                          }}
                          className="h-7 w-full rounded-md border border-zenshi-border-strong bg-zenshi-bg px-2 text-xs text-zenshi-fg"
                        >
                          <option value="">
                            {isZh ? "自动选择高速/低成本节点" : "Auto (fast/cost-effective)"}
                          </option>
                          {endpoints.map((ep) => (
                            <option key={ep.id} value={ep.id}>
                              {ep.providerLabel
                                ? `${ep.label || ep.model} · ${ep.providerLabel}`
                                : ep.label || ep.model}
                            </option>
                          ))}
                        </select>
                      </label>
                      </div>
                    </div>
                  ) : null}
                  {endpoints.filter((ep) => grp.endpointIds.includes(ep.id)).map((ep) => (
                    <div key={ep.id} className="flex flex-wrap items-center justify-between gap-2">
                      <span className="max-w-48 truncate">{ep.label || ep.model}</span>
                      {roleControls(grp, ep.id)}
                    </div>
                  ))}
                  <div className="flex flex-wrap gap-1.5">
                    {endpoints.map((ep) => {
                      const included = grp.endpointIds.includes(ep.id);
                      const pinned = grp.pinnedEndpointId === ep.id;
                      return (
                        <div
                          key={ep.id}
                          className={`inline-flex items-center rounded-md border text-[11px] ${
                            included
                              ? "border-zenshi-border-strong bg-zenshi-card text-zenshi-fg"
                              : "border-zenshi-border bg-transparent text-zenshi-muted"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => void toggleMember(grp, ep.id)}
                            className="inline-flex h-6 items-center gap-1 px-2"
                          >
                            {included ? <Check className="h-3 w-3 text-zenshi-success" aria-hidden="true" /> : null}
                            <span className="truncate max-w-36">{ep.label || ep.model}</span>
                            {ep.providerLabel ? (
                              <span
                                data-testid="routing-member-provider-badge"
                                className="truncate max-w-20 text-[11px] text-zenshi-muted"
                              >
                                {ep.providerLabel}
                              </span>
                            ) : null}
                          </button>
                          {included ? (
                            <button
                              type="button"
                              onClick={() => void togglePinMember(grp, ep.id)}
                              title={isZh ? "固定为首选主力" : "Pin as primary"}
                              className={`inline-flex h-6 w-6 items-center justify-center border-l border-zenshi-border ${
                                pinned ? "text-zenshi-primary" : "text-zenshi-muted hover:text-zenshi-fg"
                              }`}
                            >
                              <Pin className="h-3 w-3" aria-hidden="true" />
                            </button>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>

                  {otherGroups.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <span className="text-[11px] text-zenshi-muted">
                        {isZh ? "嵌套子组:" : "Nest groups:"}
                      </span>
                      {otherGroups.map((child) => {
                        const included = grp.endpointIds.includes(child.id);
                        return (
                          <button
                            key={child.id}
                            type="button"
                            onClick={() => void toggleMember(grp, child.id)}
                            className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 font-mono text-[11px] ${
                              included
                                ? "border-zenshi-primary bg-[var(--zenshi-accent-soft)] text-zenshi-primary"
                                : "border-zenshi-border text-zenshi-muted hover:text-zenshi-fg"
                            }`}
                          >
                            {included ? <Check className="h-3 w-3" aria-hidden="true" /> : null}
                            <span>{child.id}</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
