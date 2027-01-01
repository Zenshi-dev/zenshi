import type { ComputerActionName, ComputerOverlayPhase, ComputerOverlayState } from "./computer-types.js";

const phases: Record<ComputerOverlayPhase, readonly [string, string]> = {
  idle: ["Idle", "空闲"],
  observing: ["Observing", "正在查看"],
  waiting: ["Awaiting approval", "等待确认"],
  operating: ["Operating", "正在操作"],
  thinking: ["Thinking", "正在思考"],
  stopped: ["Stopped", "已停止"],
  ended: ["Ended", "已结束"],
};

const actions: Record<ComputerActionName, readonly [string, string]> = {
  list_apps: ["List apps", "查看应用列表"],
  list_windows: ["List windows", "查看窗口列表"],
  get_window: ["Find window", "查找窗口"],
  get_window_state: ["Inspect window", "查看窗口"],
  launch_app: ["Open app", "打开应用"],
  activate_window: ["Switch window", "切换窗口"],
  click: ["Click", "点击"],
  press_key: ["Press key", "按键"],
  type_text: ["Type text", "输入文字"],
  scroll: ["Scroll", "滚动"],
  set_value: ["Set value", "填写内容"],
  drag: ["Drag", "拖动"],
  perform_secondary_action: ["Secondary action", "辅助操作"],
  start_audio_recording: ["Start recording", "开始录音"],
  stop_audio_recording: ["Stop recording", "停止录音"],
};

export function computerActionLabel(action: ComputerActionName, isZh: boolean): string {
  return actions[action]?.[isZh ? 1 : 0] ?? action;
}

export function computerPhaseLabel(phase: ComputerOverlayPhase, isZh: boolean): string {
  return phases[phase][isZh ? 1 : 0];
}

export function computerOverlayLabels(overlay: ComputerOverlayState, isZh: boolean) {
  const phase = overlay.phase ?? (overlay.active ? "operating" : "idle");
  const label = phase === "operating" && overlay.customUsingLabel
    ? overlay.customUsingLabel
    : overlay.phase ? `Zenshi · ${computerPhaseLabel(phase, isZh)}` : overlay.usingLabel;
  const action = phase === "thinking" ? "" : overlay.action
    ? computerActionLabel(overlay.action, isZh)
    : overlay.actionLabel;
  const app = overlay.appName || overlay.appId;
  const stop = isZh ? "立即停止" : "Stop now";
  return {
    label,
    detail: [action, app && app !== "desktop" ? app : isZh ? "桌面" : "Desktop"].filter(Boolean).join(" · "),
    esc: overlay.escapeRegistered ? (overlay.escLabel || (isZh ? "按 Esc 停止" : "Esc to stop")) : "",
    stop,
    stopTitle: isZh ? `${stop} Zenshi 管理的电脑操作` : `${stop} — desktop actions managed by Zenshi`,
  };
}

/** Only display text and presentation data cross into the sandboxed desktop layers. */
export interface ComputerOverlayFrame extends ReturnType<typeof computerOverlayLabels> {
  readonly lang: "en" | "zh";
  readonly phase: ComputerOverlayPhase;
  readonly animate: boolean;
  readonly accent: string;
  readonly cursor: { x: number; y: number } | null;
}
