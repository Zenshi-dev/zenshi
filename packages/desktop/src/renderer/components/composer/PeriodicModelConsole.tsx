import { useEffect, useMemo, useRef, useState } from "react";
import {
  BarChart3,
  Check,
  ChevronRight,
  Lock,
  RefreshCw,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import {
  inferDesktopModelContextWindow,
  type ModelEndpointConfig,
  type ReasoningEffort,
  type RoutingGroupConfig,
} from "../../../shared/contracts.js";
import { useI18n } from "../../lib/i18n.js";
import {
  DAYLIGHT_WAVE_PALETTE,
  NIGHT_WAVE_PALETTE,
  SAKURA_WAVE_PALETTE,
  detectCurrentLiquidVariant,
  spawnLiquidWave,
} from "../../lib/liquid-fx.js";
import { ModelBrandIcon } from "../common/ModelBrandIcon.js";

export type ModelPickerViewMode = "list";

const MAX_EFFORT_WAVE_SESSION_KEY = "zenshi.maxEffortWavePlayed.v1";
let maxEffortWavePlayedMem = false;

function consumeMaxEffortFirstTimeWave(): boolean {
  if (maxEffortWavePlayedMem) return false;
  try {
    if (
      typeof window !== "undefined" &&
      window.sessionStorage?.getItem(MAX_EFFORT_WAVE_SESSION_KEY) === "1"
    ) {
      maxEffortWavePlayedMem = true;
      return false;
    }
    maxEffortWavePlayedMem = true;
    window.sessionStorage?.setItem(MAX_EFFORT_WAVE_SESSION_KEY, "1");
    return true;
  } catch {
    maxEffortWavePlayedMem = true;
    return true;
  }
}

const EFFORT_STEPS: readonly ReasoningEffort[] = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

const GOLDEN_RATIO = 0.6180339887498949;
const STAR_PARTICLE_COUNT = 22;

interface StarParticleSpec {
  readonly id: number;
  readonly yPct: number;
  readonly durationSec: number;
  readonly delaySec: number;
  readonly brightness: number;
}

function starHash01(index: number, salt: number): number {
  const value = ((index + 1) * salt * 2654435761) % 4294967296;
  return ((value >>> 8) % 1000) / 1000;
}

const STAR_PARTICLES: readonly StarParticleSpec[] = (() => {
  const raw: Array<{
    id: number;
    phase: number;
    brightness: number;
    yPct: number;
  }> = [];
  const byPhase: number[] = [];
  for (let i = 0; i < STAR_PARTICLE_COUNT; i += 1) {
    const b = 0.52 + 0.48 * starHash01(i, 61);
    raw.push({
      id: i,
      phase: ((i + 1) * GOLDEN_RATIO) % 1,
      brightness: Math.round(b * 1000) / 1000,
      yPct: 50,
    });
    byPhase.push(i);
  }
  byPhase.sort((a, b) => raw[a]!.phase - raw[b]!.phase);
  const slots = [
    10, 21, 1, 8, 19, 6, 17, 4, 15, 2, 13, 20, 0, 11, 18, 9, 16, 7, 14, 5, 12, 3,
  ];
  for (let r = 0; r < STAR_PARTICLE_COUNT; r += 1) {
    const targetIdx = byPhase[r]!;
    const slotVal = slots[r] ?? r;
    raw[targetIdx]!.yPct =
      Math.round((10 + (slotVal / (STAR_PARTICLE_COUNT - 1)) * 80) * 100) / 100;
  }
  return raw.map((item) => {
    const dur = 1.65 * (0.92 + 0.16 * starHash01(item.id, 29));
    const delay = -((item.phase + starHash01(item.id, 53) * 0.03) % 1) * dur;
    return {
      id: item.id,
      yPct: item.yPct,
      durationSec: Number(dur.toFixed(3)),
      delaySec: Number(delay.toFixed(3)),
      brightness: item.brightness,
    };
  });
})();

const KNOWN_FIXED_NON_REASONING_RE =
  /(?:gpt-4o|gpt-4-turbo|gpt-3\.5|claude-3-5|deepseek-v3(?:\.\d+)?(?:$|[-_])|deepseek-coder|llama-3|mistral-small|codestral)/i;

function formatCtxTag(tokens: number): string {
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  return `${Math.round(tokens / 1_000)}K`;
}

function detentTargetIndex(
  currentIndex: number,
  ptrPct: number,
  count: number,
): number {
  if (count <= 1) return 0;
  const p = Math.min(1, Math.max(0, ptrPct));
  const step = 1 / (count - 1);
  let idx = Math.min(count - 1, Math.max(0, currentIndex));
  if (p >= idx * step) {
    while (idx < count - 1 && p >= (idx + 1 / 3) * step - 1e-9) {
      idx += 1;
    }
  } else {
    while (idx > 0 && p <= (idx - 1 / 3) * step + 1e-9) {
      idx -= 1;
    }
  }
  return idx;
}

export interface PeriodicModelConsoleProps {
  readonly enabledEndpoints: readonly ModelEndpointConfig[];
  readonly routingGroups: readonly RoutingGroupConfig[];
  readonly activeGroupId: string;
  readonly reasoningEffort: ReasoningEffort;
  readonly layout?: string;
  readonly onLayoutChange?: (next: ModelPickerViewMode) => void;
  readonly onSelectGroup: (groupId: string) => void;
  readonly onChangeReasoningEffort: (effort: ReasoningEffort) => void;
  readonly onRefreshModels?: () => void;
  readonly onOpenUsageSettings?: () => void;
  readonly onOpenRoutingSettings: () => void;
  readonly onClose: () => void;
  readonly effortLabelFor: (effort: ReasoningEffort) => string;
}

export function PeriodicModelConsole({
  enabledEndpoints,
  routingGroups,
  activeGroupId,
  reasoningEffort,
  onSelectGroup,
  onChangeReasoningEffort,
  onRefreshModels,
  onOpenUsageSettings,
  onOpenRoutingSettings,
  onClose,
  effortLabelFor,
}: PeriodicModelConsoleProps) {
  const { t, locale } = useI18n();
  const isZh = locale.startsWith("zh");
  const [filterQuery, setFilterQuery] = useState("");
  const [hoveredGroupId, setHoveredGroupId] = useState<string | null>(null);
  const sliderTrackRef = useRef<HTMLDivElement | null>(null);
  const isDraggingSliderRef = useRef(false);

  const targetIdx = Math.max(0, EFFORT_STEPS.indexOf(reasoningEffort));
  const targetPct = targetIdx / (EFFORT_STEPS.length - 1);
  const [visualPct, setVisualPct] = useState(targetPct);
  const [riseKey, setRiseKey] = useState(0);
  const prevEffortRef = useRef(reasoningEffort);

  useEffect(() => {
    if (prevEffortRef.current !== reasoningEffort) {
      prevEffortRef.current = reasoningEffort;
      setRiseKey((k) => k + 1);
    }
  }, [reasoningEffort]);

  // Smooth damped catch-up physics along the 28px optical capsule track
  useEffect(() => {
    if (Math.abs(visualPct - targetPct) < 0.002) {
      if (visualPct !== targetPct) setVisualPct(targetPct);
      return;
    }
    if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
      setVisualPct(targetPct);
      return;
    }
    let rafId = 0;
    let cur = visualPct;
    const step = () => {
      const diff = targetPct - cur;
      if (Math.abs(diff) < 0.003) {
        setVisualPct(targetPct);
        return;
      }
      cur += diff * 0.34;
      setVisualPct(cur);
      rafId = window.requestAnimationFrame(step);
    };
    rafId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(rafId);
  }, [targetPct, visualPct]);

  const q = filterQuery.trim().toLowerCase();
  const filteredEndpoints = useMemo(
    () =>
      q
        ? enabledEndpoints.filter((ep) =>
            `${ep.label} ${ep.model} ${ep.baseUrl}`.toLowerCase().includes(q),
          )
        : enabledEndpoints,
    [enabledEndpoints, q],
  );

  const visibleGroups = useMemo(
    () =>
      routingGroups.filter(
        (g) =>
          (enabledEndpoints.length >= 2 || g.strategy === "orchestrator" || g.id === activeGroupId) &&
          (!q || `${g.label} ${g.strategy}`.toLowerCase().includes(q)),
      ),
    [enabledEndpoints.length, routingGroups, q, activeGroupId],
  );

  const activeEndpoint = useMemo(() => {
    const inspectId = hoveredGroupId ?? activeGroupId;
    if (inspectId.startsWith("model/")) {
      const epId = inspectId.slice("model/".length);
      return enabledEndpoints.find((e) => e.id === epId) ?? enabledEndpoints[0];
    }
    if (enabledEndpoints.length === 1) return enabledEndpoints[0];
    return undefined;
  }, [activeGroupId, enabledEndpoints, hoveredGroupId]);

  const isClaudeSelected = Boolean(
    activeEndpoint &&
      /claude|anthropic/i.test(`${activeEndpoint.model} ${activeEndpoint.label}`),
  );
  const isEffortLocked = Boolean(
    activeEndpoint && KNOWN_FIXED_NON_REASONING_RE.test(activeEndpoint.model),
  );

  const triggerMaxEffortInhaleWave = (origin?: {
    readonly clientX: number;
    readonly clientY: number;
  }) => {
    if (typeof window === "undefined" || !consumeMaxEffortFirstTimeWave()) return;
    const rect = sliderTrackRef.current?.getBoundingClientRect();
    const ox =
      origin?.clientX ?? (rect ? rect.left + rect.width - 14 : window.innerWidth * 0.5);
    const oy =
      origin?.clientY ?? (rect ? rect.top + rect.height / 2 : window.innerHeight - 120);
    const variant = detectCurrentLiquidVariant();
    spawnLiquidWave(ox, oy, variant === "dark", {
      mode: "center",
      peel: false,
      palette:
        variant === "sakura"
          ? SAKURA_WAVE_PALETTE
          : variant === "dark"
            ? NIGHT_WAVE_PALETTE
            : DAYLIGHT_WAVE_PALETTE,
      anticDur: 0.34,
      travelDur: 1.9,
      totalDur: 2.95,
    });
  };

  const applyEffortChange = (
    next: ReasoningEffort,
    origin?: { readonly clientX: number; readonly clientY: number },
  ) => {
    if (next === reasoningEffort) return;
    const enteredMax = next === "max" && reasoningEffort !== "max";
    onChangeReasoningEffort(next);
    if (enteredMax) {
      triggerMaxEffortInhaleWave(origin);
    }
  };

  const commitSliderPointer = (clientX: number, snapNearest = false) => {
    if (isEffortLocked) return;
    const el = sliderTrackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 28) return;
    // Align pointer coordinate to exact knob centers [14px .. width - 14px]
    const usable = rect.width - 28;
    const ptrPct = Math.min(1, Math.max(0, (clientX - (rect.left + 14)) / usable));
    const idx = snapNearest
      ? Math.round(ptrPct * (EFFORT_STEPS.length - 1))
      : detentTargetIndex(targetIdx, ptrPct, EFFORT_STEPS.length);
    const next = EFFORT_STEPS[idx] ?? "medium";
    applyEffortChange(next, {
      clientX: rect.left + 14 + usable * (idx / (EFFORT_STEPS.length - 1)),
      clientY: rect.top + rect.height / 2,
    });
  };

  const knobPosCss = `calc(14px + (100% - 28px) * ${visualPct.toFixed(4)})`;
  const isOff = reasoningEffort === "none";
  const energyAttr =
    reasoningEffort === "max"
      ? "max"
      : reasoningEffort === "high" || reasoningEffort === "xhigh"
        ? "high"
        : "normal";

  const activeEffortDisplay = isEffortLocked
    ? isZh
      ? "固定"
      : "Fixed"
    : reasoningEffort === "none"
      ? isZh
        ? "无"
        : "Off"
      : effortLabelFor(reasoningEffort);

  return (
    <div
      role="menu"
      aria-label="Routing group or model"
      data-testid="composer-model-popover"
      className="absolute bottom-full left-0 z-30 mb-2 w-[min(23rem,calc(100vw-1.5rem))] rounded-2xl border border-zenshi-border-strong bg-zenshi-card p-2.5 text-xs"
      style={{ boxShadow: "var(--zenshi-shadow-md)" }}
    >
      <div data-testid="model-selector-panel" className="flex flex-col">
        {/* Header */}
        <div
          data-testid="model-selector-header"
          className="flex items-center justify-between gap-2 pb-1.5"
        >
          <span className="px-1 text-[11px] font-medium text-zenshi-muted">
            {t("composer.modelsHeader")}
          </span>
          <button
            type="button"
            onClick={() => onRefreshModels?.()}
            aria-label="Refresh models"
            title="Refresh models"
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
          >
            <RefreshCw className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>

        {/* Filter Input when 5+ endpoints are configured */}
        {enabledEndpoints.length >= 5 ? (
          <div className="pb-2">
            <div className="flex h-7 items-center gap-1.5 rounded-md border border-zenshi-border bg-[var(--zenshi-fill-subtle)] px-2">
              <Search className="h-3 w-3 shrink-0 text-zenshi-muted" aria-hidden="true" />
              <input
                type="text"
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                placeholder={isZh ? "筛选模型…" : "Filter models…"}
                aria-label={isZh ? "筛选模型" : "Filter models"}
                className="zenshi-bare-input h-full min-w-0 flex-1 bg-transparent text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)]"
              />
            </div>
          </div>
        ) : null}

        {/* Configured Models & Smart Multi-Endpoint Routers */}
        <div data-testid="model-picker-list-view" className="max-h-60 overflow-y-auto">
          {visibleGroups.length > 0 ? (
            <div className="space-y-0.5 pb-1.5">
              {visibleGroups.map((grp) => {
                const selected = grp.id === activeGroupId;
                const isOrchestrator = grp.strategy === "orchestrator";
                const resolvePairLabel = (id: string | undefined): string | null => {
                  if (!id) return null;
                  const ep = enabledEndpoints.find((e) => e.id === id);
                  return ep ? ep.label?.trim() || ep.model : null;
                };
                const plannerEp =
                  enabledEndpoints.find((e) => e.id === grp.orchestratorEndpointId) ??
                  enabledEndpoints.find((e) => e.tier === "flagship" || e.tier === "reasoning") ??
                  enabledEndpoints[0];
                const executorEp =
                  enabledEndpoints.find((e) => e.id === grp.executorEndpointId) ??
                  enabledEndpoints.find((e) => e.id !== plannerEp?.id && (e.tier === "fast" || e.tier === "standard")) ??
                  enabledEndpoints.find((e) => e.id !== plannerEp?.id) ??
                  plannerEp;
                const pairSubtitle = isOrchestrator && plannerEp
                  ? `${resolvePairLabel(plannerEp.id) ?? plannerEp.model}${
                      executorEp && executorEp.id !== plannerEp.id
                        ? ` → ${resolvePairLabel(executorEp.id) ?? executorEp.model}`
                        : ""
                    }`
                  : null;
                return (
                  <button
                    key={grp.id}
                    type="button"
                    role="menuitem"
                    data-testid={isOrchestrator ? "model-selector-orchestrator-item" : "model-selector-item"}
                    onMouseEnter={() => setHoveredGroupId(grp.id)}
                    onMouseLeave={() => setHoveredGroupId(null)}
                    onClick={() => {
                      onSelectGroup(grp.id);
                      onClose();
                    }}
                    className={`flex min-h-8 w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left transition-colors duration-150 motion-reduce:transition-none ${
                      selected
                        ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                        : "text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <ModelBrandIcon label={grp.label} className="h-4 w-4 shrink-0" />
                      <span className="min-w-0">
                        <span className="block truncate">{grp.label}</span>
                        {pairSubtitle ? (
                          <span className="block truncate font-mono text-[11px] font-normal text-zenshi-muted">
                            {pairSubtitle}
                          </span>
                        ) : null}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5">
                      <span className="font-mono text-[11px] text-zenshi-muted">
                        {isOrchestrator ? "PAIR" : "AUTO"}
                      </span>
                      {selected ? (
                        <Check className="h-3.5 w-3.5 text-zenshi-fg" aria-hidden="true" />
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : null}

          {filteredEndpoints.length > 0 ? (
            <div
              className={`space-y-0.5 ${
                visibleGroups.length > 0 ? "border-t border-zenshi-border pt-1.5" : ""
              }`}
            >
              {filteredEndpoints.map((ep) => {
                const pinId = `model/${ep.id}`;
                const selected =
                  activeGroupId === pinId ||
                  (enabledEndpoints.length === 1 &&
                    !activeGroupId.startsWith("model/") &&
                    !routingGroups.some((g) => g.id === activeGroupId && g.strategy === "orchestrator"));
                const ctxTokens =
                  ep.contextWindow ?? inferDesktopModelContextWindow(ep.model, ep.baseUrl);
                const remSub =
                  ep.billing === "subscription" && typeof ep.quotaUsedPct === "number"
                    ? Math.max(0, 100 - ep.quotaUsedPct)
                    : null;
                const displayTitle = ep.label?.trim() || ep.model;
                const showModelSub =
                  Boolean(ep.label?.trim()) &&
                  ep.label.trim().toLowerCase() !== ep.model.trim().toLowerCase();

                return (
                  <button
                    key={ep.id}
                    type="button"
                    role="menuitem"
                    data-testid="model-selector-item"
                    onMouseEnter={() => setHoveredGroupId(pinId)}
                    onMouseLeave={() => setHoveredGroupId(null)}
                    onClick={() => {
                      onSelectGroup(pinId);
                      onClose();
                    }}
                    className={`flex min-h-8 w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors duration-150 motion-reduce:transition-none ${
                      selected
                        ? "bg-[var(--zenshi-fill-muted)] font-medium text-zenshi-fg"
                        : "text-zenshi-fg-secondary hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <ModelBrandIcon
                        model={ep.model}
                        label={ep.label}
                        baseUrl={ep.baseUrl}
                        className="h-4 w-4 shrink-0"
                      />
                      <span className="min-w-0">
                        <span className="block truncate">{displayTitle}</span>
                        {showModelSub ? (
                          <span className="block truncate font-mono text-[11px] font-normal text-zenshi-muted">
                            {ep.model}
                          </span>
                        ) : null}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] tabular-nums">
                      {remSub !== null ? (
                        <span
                          className={
                            remSub <= 15
                              ? "text-zenshi-danger"
                              : remSub <= 35
                                ? "text-zenshi-warning"
                                : "text-zenshi-success"
                          }
                        >
                          5h {remSub}%
                        </span>
                      ) : null}
                      <span className="text-zenshi-muted">{formatCtxTag(ctxTokens)}</span>
                      {selected ? (
                        <Check className="h-3.5 w-3.5 text-zenshi-fg" aria-hidden="true" />
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : enabledEndpoints.length === 0 ? (
            <div className="py-2">
              <p className="px-1 text-zenshi-muted">{t("composer.noModelsConfigured")}</p>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenRoutingSettings();
                }}
                className="mt-2 inline-flex h-7 w-full items-center justify-center rounded-md bg-zenshi-fg px-2.5 text-xs font-medium text-zenshi-bg transition-opacity duration-150 hover:opacity-90 motion-reduce:transition-none"
              >
                {t("composer.configureModel")}
              </button>
            </div>
          ) : (
            <p className="px-2 py-3 text-center text-zenshi-muted">
              {isZh ? "无匹配模型" : "No matching models"}
            </p>
          )}
        </div>

        {/* Full-Bleed 28px Optical Starfield Reasoning Effort Slider */}
        {enabledEndpoints.length > 0 ? (
          <div
            data-testid="model-selector-effort-section"
            className="mt-2 border-t border-zenshi-border pt-2"
          >
            <div className="mb-1.5 flex min-h-5 items-center justify-between gap-2 px-0.5">
              <span className="text-xs font-medium text-zenshi-fg-secondary">
                {t("composer.thinking")}
              </span>
              <span
                key={riseKey}
                data-testid="model-selector-effort-active-label"
                className={`zenshi-effort-val-rise inline-flex items-center gap-1 text-xs font-semibold ${
                  isEffortLocked || isOff
                    ? "text-zenshi-muted"
                    : "text-zenshi-primary"
                }`}
              >
                {isEffortLocked ? (
                  <Lock className="h-3 w-3" aria-hidden="true" />
                ) : null}
                <span>{activeEffortDisplay}</span>
              </span>
            </div>

            <div
              ref={sliderTrackRef}
              role="slider"
              tabIndex={isEffortLocked ? -1 : 0}
              aria-label={t("composer.thinking")}
              aria-valuemin={0}
              aria-valuemax={EFFORT_STEPS.length - 1}
              aria-valuenow={targetIdx}
              aria-valuetext={activeEffortDisplay}
              data-testid="model-effort-slider-track"
              data-energy={isOff || isEffortLocked ? "none" : energyAttr}
              data-locked={isEffortLocked ? "true" : "false"}
              onKeyDown={(ev) => {
                if (isEffortLocked) return;
                if (ev.key === "ArrowRight" || ev.key === "ArrowUp") {
                  ev.preventDefault();
                  const next = EFFORT_STEPS[Math.min(EFFORT_STEPS.length - 1, targetIdx + 1)];
                  if (next) applyEffortChange(next);
                } else if (ev.key === "ArrowLeft" || ev.key === "ArrowDown") {
                  ev.preventDefault();
                  const next = EFFORT_STEPS[Math.max(0, targetIdx - 1)];
                  if (next) applyEffortChange(next);
                }
              }}
              onPointerDown={(ev) => {
                if (isEffortLocked) return;
                isDraggingSliderRef.current = true;
                ev.currentTarget.setPointerCapture?.(ev.pointerId);
                commitSliderPointer(ev.clientX, true);
              }}
              onPointerMove={(ev) => {
                if (!isDraggingSliderRef.current || isEffortLocked) return;
                commitSliderPointer(ev.clientX, false);
              }}
              onPointerUp={(ev) => {
                if (!isDraggingSliderRef.current) return;
                isDraggingSliderRef.current = false;
                ev.currentTarget.releasePointerCapture?.(ev.pointerId);
              }}
              onPointerCancel={() => {
                isDraggingSliderRef.current = false;
              }}
              className="zenshi-effort-track"
            >
              {/* Optical Gradient Fill + Sweeping Specular Ribbon */}
              <div
                data-off={isOff || isEffortLocked ? "true" : "false"}
                className="zenshi-effort-fill"
                style={{ width: knobPosCss }}
              >
                {!isOff && !isEffortLocked && !isClaudeSelected ? (
                  <div className="zenshi-effort-sheen" aria-hidden="true" />
                ) : null}
              </div>

              {/* 22 Golden-Ratio Drifting Star Particles */}
              {!isOff && !isEffortLocked && !isClaudeSelected ? (
                <div
                  className="zenshi-effort-stars"
                  style={{
                    width: knobPosCss,
                    opacity: Number((0.55 + 0.45 * visualPct).toFixed(2)),
                  }}
                  aria-hidden="true"
                >
                  {STAR_PARTICLES.map((sp) => (
                    <span
                      key={sp.id}
                      className="zenshi-effort-star"
                      style={{
                        top: `${sp.yPct}%`,
                        animationDuration: `${sp.durationSec}s`,
                        animationDelay: `${sp.delaySec}s`,
                      }}
                    >
                      <span
                        className="zenshi-effort-star-dot"
                        style={{
                          opacity: sp.brightness,
                          transform: `scale(${sp.brightness})`,
                        }}
                      />
                    </span>
                  ))}
                </div>
              ) : null}

              {/* 5 Subtle 3px Detent Tick Dots + Accessible Step Click Targets */}
              <div className="absolute inset-0 flex" aria-hidden="false">
                {EFFORT_STEPS.map((lv, idx) => {
                  const stepPct = idx / (EFFORT_STEPS.length - 1);
                  const tickPos = `calc(14px + (100% - 28px) * ${stepPct})`;
                  const reached = idx <= targetIdx && !isOff && !isEffortLocked;
                  return (
                    <button
                      key={lv}
                      type="button"
                      tabIndex={-1}
                      disabled={isEffortLocked}
                      data-testid={`model-selector-effort-${lv}`}
                      aria-label={effortLabelFor(lv)}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        if (!isEffortLocked) {
                          const r = ev.currentTarget.getBoundingClientRect();
                          applyEffortChange(lv, {
                            clientX: r.left + r.width / 2,
                            clientY: r.top + r.height / 2,
                          });
                        }
                      }}
                      className="h-full flex-1 bg-transparent"
                    >
                      <span
                        aria-hidden="true"
                        data-on={reached ? "true" : "false"}
                        className="zenshi-effort-tick"
                        style={{ left: tickPos }}
                      />
                    </button>
                  );
                })}
              </div>

              {/* Full-Height 28x28px Pure White Tactile Knob (or 24x30px Notched Fader Cap for Claude) */}
              <div
                aria-hidden="true"
                data-fader={isClaudeSelected ? "claude" : "orb"}
                className="zenshi-effort-knob"
                style={{ left: knobPosCss }}
              >
                {isClaudeSelected ? (
                  <span className="zenshi-effort-knob-notch" />
                ) : null}
              </div>
            </div>
          </div>
        ) : null}

        {/* Footer Actions: View Usage | Manage Models */}
        <div className="mt-2 grid grid-cols-2 gap-1 border-t border-zenshi-border pt-1.5">
          {onOpenUsageSettings ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onClose();
                onOpenUsageSettings();
              }}
              className="flex h-7 items-center justify-between rounded-md px-2 text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
            >
              <span className="inline-flex items-center gap-1.5 truncate">
                <BarChart3 className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
                <span className="truncate">{t("composer.viewUsage")}</span>
              </span>
              <ChevronRight className="h-3 w-3 shrink-0 text-zenshi-muted" aria-hidden="true" />
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onClose();
              onOpenRoutingSettings();
            }}
            className="flex h-7 items-center justify-between rounded-md px-2 text-zenshi-fg-secondary transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
          >
            <span className="inline-flex items-center gap-1.5 truncate">
              <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
              <span className="truncate">{t("composer.manageModels")}</span>
            </span>
            <ChevronRight className="h-3 w-3 shrink-0 text-zenshi-muted" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}
