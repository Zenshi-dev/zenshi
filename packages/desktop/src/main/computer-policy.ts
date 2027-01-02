/**
 * Policy engine, key normalization, risk classification, observation tracker,
 * and atomic configuration persistence for Zenshi Computer Use.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  COMPUTER_ERROR_CODES,
  DEFAULT_COMPUTER_USE_SETTINGS,
  type ComputerActionRequest,
  type ComputerMessagesReadPolicy,
  type ComputerOverlayStrings,
  type ComputerRiskTier,
  type ComputerSoundMode,
  type ComputerUseSettings,
} from "../shared/computer-types.js";

// ---------------------------------------------------------------------------
// Config Persistence (~/.zenshi/computer-use/config.json)
// ---------------------------------------------------------------------------

const VALID_SOUND_MODES = new Set<ComputerSoundMode>([
  "foregroundClicks",
  "foregroundAndBackgroundClicks",
  "off",
]);

const VALID_MESSAGES_POLICIES = new Set<ComputerMessagesReadPolicy>([
  "allowAll",
  "allowUnconfigured",
  "askPerChat",
]);

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function getComputerUseConfigPath(): string {
  return path.join(os.homedir(), ".zenshi", "computer-use", "config.json");
}

function sanitizeOverlayStrings(raw: unknown): ComputerOverlayStrings | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const usingComputer = typeof obj["usingComputer"] === "string" ? obj["usingComputer"].trim() : "";
  const escToCancel = typeof obj["escToCancel"] === "string" ? obj["escToCancel"].trim() : "";
  if (!usingComputer && !escToCancel) return undefined;
  return {
    usingComputer: usingComputer || "Zenshi is using your computer",
    escToCancel: escToCancel || "Esc to cancel",
  };
}

export function normalizeComputerUseSettings(
  partial: Partial<ComputerUseSettings> | Record<string, unknown> | undefined,
  base: ComputerUseSettings = DEFAULT_COMPUTER_USE_SETTINGS,
): ComputerUseSettings {
  if (!partial || typeof partial !== "object") {
    return {
      ...base,
      alwaysAllowedAppIds: [...base.alwaysAllowedAppIds],
      officeLiveControl: { ...base.officeLiveControl },
      ...(base.strings ? { strings: { ...base.strings } } : {}),
    };
  }
  const src = partial as Record<string, unknown>;

  const enabled = typeof src["enabled"] === "boolean" ? src["enabled"] : base.enabled;
  const alwaysHidePip =
    typeof src["alwaysHidePip"] === "boolean" ? src["alwaysHidePip"] : base.alwaysHidePip;
  const animateOverlay =
    typeof src["animateOverlay"] === "boolean" ? src["animateOverlay"] : base.animateOverlay;
  const lockedUseEnabled =
    typeof src["lockedUseEnabled"] === "boolean" ? src["lockedUseEnabled"] : base.lockedUseEnabled;
  const appshotsEnabled =
    typeof src["appshotsEnabled"] === "boolean" ? src["appshotsEnabled"] : base.appshotsEnabled;
  const audioEnabled =
    typeof src["audioEnabled"] === "boolean" ? src["audioEnabled"] : base.audioEnabled;

  const rawSoundMode = src["soundMode"];
  const soundMode: ComputerSoundMode =
    typeof rawSoundMode === "string" && VALID_SOUND_MODES.has(rawSoundMode as ComputerSoundMode)
      ? (rawSoundMode as ComputerSoundMode)
      : base.soundMode;

  const rawMessagesPolicy = src["messagesReadPolicy"];
  const messagesReadPolicy: ComputerMessagesReadPolicy =
    typeof rawMessagesPolicy === "string" &&
    VALID_MESSAGES_POLICIES.has(rawMessagesPolicy as ComputerMessagesReadPolicy)
      ? (rawMessagesPolicy as ComputerMessagesReadPolicy)
      : base.messagesReadPolicy;

  const rawAccent = typeof src["accentColor"] === "string" ? src["accentColor"].trim() : "";
  const accentColor = HEX_COLOR_RE.test(rawAccent) ? rawAccent : base.accentColor;

  let alwaysAllowedAppIds: string[] = [...base.alwaysAllowedAppIds];
  if (Array.isArray(src["alwaysAllowedAppIds"])) {
    const seen = new Set<string>();
    alwaysAllowedAppIds = [];
    for (const item of src["alwaysAllowedAppIds"]) {
      if (typeof item !== "string") continue;
      const trimmed = item.trim();
      if (!trimmed) continue;
      const key = trimmed.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      alwaysAllowedAppIds.push(trimmed);
    }
  }

  const rawOffice = src["officeLiveControl"];
  const officeObj =
    rawOffice && typeof rawOffice === "object" ? (rawOffice as Record<string, unknown>) : undefined;
  const officeLiveControl = {
    excel:
      typeof officeObj?.["excel"] === "boolean"
        ? officeObj["excel"]
        : base.officeLiveControl.excel,
    powerpoint:
      typeof officeObj?.["powerpoint"] === "boolean"
        ? officeObj["powerpoint"]
        : base.officeLiveControl.powerpoint,
    word:
      typeof officeObj?.["word"] === "boolean" ? officeObj["word"] : base.officeLiveControl.word,
  };

  const strings =
    "strings" in src
      ? (sanitizeOverlayStrings(src["strings"]) ?? base.strings)
      : base.strings
        ? { ...base.strings }
        : undefined;

  return {
    enabled,
    alwaysAllowedAppIds,
    soundMode,
    alwaysHidePip,
    animateOverlay,
    accentColor,
    lockedUseEnabled,
    appshotsEnabled,
    audioEnabled,
    messagesReadPolicy,
    officeLiveControl,
    ...(strings ? { strings } : {}),
  };
}

export function loadComputerUseSettings(
  configPath: string = getComputerUseConfigPath(),
): ComputerUseSettings {
  try {
    if (!fs.existsSync(configPath)) {
      return normalizeComputerUseSettings(undefined, DEFAULT_COMPUTER_USE_SETTINGS);
    }
    const rawText = fs.readFileSync(configPath, "utf8");
    const parsed = JSON.parse(rawText) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return normalizeComputerUseSettings(undefined, DEFAULT_COMPUTER_USE_SETTINGS);
    }
    return normalizeComputerUseSettings(parsed as Record<string, unknown>, DEFAULT_COMPUTER_USE_SETTINGS);
  } catch {
    return normalizeComputerUseSettings(undefined, DEFAULT_COMPUTER_USE_SETTINGS);
  }
}

export function saveComputerUseSettings(
  settings: ComputerUseSettings,
  configPath: string = getComputerUseConfigPath(),
): ComputerUseSettings {
  const normalized = normalizeComputerUseSettings(settings, DEFAULT_COMPUTER_USE_SETTINGS);
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
  fs.renameSync(tmpPath, configPath);
  return normalized;
}

// ---------------------------------------------------------------------------
// Key Normalization, Validation & Win32 VK Mapping
// ---------------------------------------------------------------------------

const DISALLOWED_KEY_TOKENS = new Set([
  "meta",
  "meta_l",
  "meta_r",
  "win",
  "win_l",
  "win_r",
  "lwin",
  "rwin",
  "windows",
  "windows_l",
  "windows_r",
  "super",
  "super_l",
  "super_r",
  "os",
  "os_l",
  "os_r",
  "cmd",
  "cmd_l",
  "cmd_r",
  "command",
  "command_l",
  "command_r",
]);

const KEYSYM_ALIASES: Readonly<Record<string, string>> = {
  control: "Control",
  ctrl: "Control",
  control_l: "Control",
  control_r: "Control",
  ctrl_l: "Control",
  ctrl_r: "Control",
  alt: "Alt",
  alt_l: "Alt",
  alt_r: "Alt",
  option: "Alt",
  shift: "Shift",
  shift_l: "Shift",
  shift_r: "Shift",
  return: "Return",
  enter: "Return",
  tab: "Tab",
  iso_left_tab: "Tab",
  space: "space",
  " ": "space",
  period: "period",
  ".": "period",
  greater: "greater",
  ">": "greater",
  less: "less",
  "<": "less",
  comma: "comma",
  ",": "comma",
  slash: "slash",
  "/": "slash",
  question: "question",
  "?": "question",
  minus: "minus",
  "-": "minus",
  equal: "equal",
  "=": "equal",
  plus: "plus",
  escape: "Escape",
  esc: "Escape",
  backspace: "BackSpace",
  delete: "Delete",
  del: "Delete",
  home: "Home",
  end: "End",
  page_up: "Page_Up",
  pageup: "Page_Up",
  prior: "Page_Up",
  page_down: "Page_Down",
  pagedown: "Page_Down",
  next: "Page_Down",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  insert: "Insert",
  ins: "Insert",
  numpad_0: "KP_0",
  numpad_1: "KP_1",
  numpad_2: "KP_2",
  numpad_3: "KP_3",
  numpad_4: "KP_4",
  numpad_5: "KP_5",
  numpad_6: "KP_6",
  numpad_7: "KP_7",
  numpad_8: "KP_8",
  numpad_9: "KP_9",
  kp_0: "KP_0",
  kp_1: "KP_1",
  kp_2: "KP_2",
  kp_3: "KP_3",
  kp_4: "KP_4",
  kp_5: "KP_5",
  kp_6: "KP_6",
  kp_7: "KP_7",
  kp_8: "KP_8",
  kp_9: "KP_9",
  numpad_add: "KP_Add",
  kp_add: "KP_Add",
  numpad_subtract: "KP_Subtract",
  kp_subtract: "KP_Subtract",
  numpad_multiply: "KP_Multiply",
  kp_multiply: "KP_Multiply",
  numpad_divide: "KP_Divide",
  kp_divide: "KP_Divide",
  numpad_decimal: "KP_Decimal",
  kp_decimal: "KP_Decimal",
  numpad_enter: "KP_Enter",
  kp_enter: "KP_Enter",
};

function normalizeSingleKeyToken(rawToken: string): string {
  const trimmed = rawToken.trim();
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  if (lower in KEYSYM_ALIASES) {
    return KEYSYM_ALIASES[lower]!;
  }
  const fMatch = lower.match(/^f(\d{1,2})$/);
  if (fMatch) {
    const num = Number.parseInt(fMatch[1]!, 10);
    if (num >= 1 && num <= 24) {
      return `F${num}`;
    }
  }
  if (/^[a-zA-Z0-9]$/.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  return trimmed;
}

export function normalizeX11KeyCombo(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (!trimmed) return "";
  const parts = trimmed
    .split("+")
    .map((segment) => normalizeSingleKeyToken(segment))
    .filter((segment) => segment.length > 0);
  return parts.join("+");
}

export type KeyValidationResult =
  | {
      readonly ok: true;
      readonly normalized: string;
      readonly tokens: readonly string[];
    }
  | {
      readonly ok: false;
      readonly errorCode: number;
      readonly error: string;
    };

export function validateKeyCombo(rawKey: string): KeyValidationResult {
  const trimmed = rawKey.trim();
  if (!trimmed) {
    return {
      ok: false,
      errorCode: COMPUTER_ERROR_CODES.DISALLOWED_KEY,
      error: "Key combo cannot be empty",
    };
  }
  const rawTokens = trimmed
    .split("+")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (rawTokens.length === 0) {
    return {
      ok: false,
      errorCode: COMPUTER_ERROR_CODES.DISALLOWED_KEY,
      error: "Key combo cannot be empty",
    };
  }

  for (const token of rawTokens) {
    if (DISALLOWED_KEY_TOKENS.has(token.toLowerCase())) {
      return {
        ok: false,
        errorCode: COMPUTER_ERROR_CODES.DISALLOWED_KEY,
        error: `Key "${token}" is not permitted for automated desktop control`,
      };
    }
  }

  const tokens = rawTokens.map((token) => normalizeSingleKeyToken(token));
  return {
    ok: true,
    normalized: tokens.join("+"),
    tokens,
  };
}

const WIN32_VK_MAP: Readonly<Record<string, number>> = {
  Control: 0x11,
  Alt: 0x12,
  Shift: 0x10,
  Return: 0x0d,
  Tab: 0x09,
  space: 0x20,
  Escape: 0x1b,
  BackSpace: 0x08,
  Delete: 0x2e,
  Insert: 0x2d,
  Home: 0x24,
  End: 0x23,
  Page_Up: 0x21,
  Page_Down: 0x22,
  Up: 0x26,
  Down: 0x28,
  Left: 0x25,
  Right: 0x27,
  period: 0xbe,
  greater: 0xbe,
  comma: 0xbc,
  less: 0xbc,
  slash: 0xbf,
  question: 0xbf,
  minus: 0xbd,
  equal: 0xbb,
  plus: 0xbb,
  KP_0: 0x60,
  KP_1: 0x61,
  KP_2: 0x62,
  KP_3: 0x63,
  KP_4: 0x64,
  KP_5: 0x65,
  KP_6: 0x66,
  KP_7: 0x67,
  KP_8: 0x68,
  KP_9: 0x69,
  KP_Multiply: 0x6a,
  KP_Add: 0x6b,
  KP_Subtract: 0x6d,
  KP_Decimal: 0x6e,
  KP_Divide: 0x6f,
  KP_Enter: 0x0d,
};

export function resolveWin32VirtualKey(keysym: string): number | null {
  const normalized = normalizeSingleKeyToken(keysym);
  if (!normalized) return null;
  if (normalized in WIN32_VK_MAP) {
    return WIN32_VK_MAP[normalized]!;
  }
  const fMatch = normalized.match(/^F(\d{1,2})$/);
  if (fMatch) {
    const num = Number.parseInt(fMatch[1]!, 10);
    if (num >= 1 && num <= 24) {
      return 0x70 + (num - 1);
    }
  }
  if (/^[a-z]$/i.test(normalized)) {
    return normalized.toUpperCase().charCodeAt(0);
  }
  if (/^[0-9]$/.test(normalized)) {
    return normalized.charCodeAt(0);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Blocked App & Lock-Screen Detection
// ---------------------------------------------------------------------------

const BLOCKED_APP_PATTERNS: readonly RegExp[] = [
  // Terminals and shells
  /(?:^|[\\/.\s_-])cmd\.exe(?:$|[\\/\s_-])/i,
  /\bpowershell(?:\.exe)?\b/i,
  /\bpwsh(?:\.exe)?\b/i,
  /\bwindowsterminal(?:\.exe)?\b/i,
  /(?:^|[\\/.\s_-])wt\.exe(?:$|[\\/\s_-])/i,
  /\bterminal\.app\b/i,
  /\bcom\.apple\.terminal\b/i,
  /\biterm2?(?:\.app)?\b/i,
  /\bcom\.googlecode\.iterm2\b/i,
  // Password managers
  /\b1password\b/i,
  /\bbitwarden\b/i,
  /\bkeepass(?:xc)?\b/i,
  /\blastpass\b/i,
  // OS security, elevation, and anti-malware
  /\bwindowsdefender\b/i,
  /\bsecurityhealth\w*\b/i,
  /\bdefender\b/i,
  /\bmsmpeng\b/i,
  /\buac\b/i,
  /(?:^|[\\/.\s_-])consent\.exe(?:$|[\\/\s_-])/i,
  // Self-automation protection
  /\bzenshi\b/i,
];

const LOCK_SCREEN_PATTERNS: readonly RegExp[] = [
  /(?:^|[\\/.\s_-])lockapp\.exe(?:$|[\\/\s_-])/i,
  /(?:^|[\\/.\s_-])logonui\.exe(?:$|[\\/\s_-])/i,
  /\bloginwindow\b/i,
  /\bwindows default lock screen\b/i,
];

export function isLockScreenWindow(appIdOrPath: string, title?: string): boolean {
  const haystack = `${appIdOrPath || ""} ${title || ""}`.trim();
  if (!haystack) return false;
  return LOCK_SCREEN_PATTERNS.some((pattern) => pattern.test(haystack));
}

export function isBlockedAppOrWindow(appIdOrPath: string, title?: string): boolean {
  const haystack = `${appIdOrPath || ""} ${title || ""}`.trim();
  if (!haystack) return false;
  return BLOCKED_APP_PATTERNS.some((pattern) => pattern.test(haystack));
}

// ---------------------------------------------------------------------------
// 4-Tier Confirmation Risk Taxonomy
// ---------------------------------------------------------------------------

const HIGH_RISK_KEY_COMBOS = new Set([
  "Control+Alt+Delete",
  "Alt+F4",
  "Control+Shift+Escape",
  "Control+Shift+Delete",
]);

const DESTRUCTIVE_SECONDARY_ACTION_RE =
  /\b(delete|remove|erase|uninstall|format|shutdown|restart|sign\s*out|log\s*out|purchase|pay|send|submit|publish)\b/i;

const SENSITIVE_HANDOFF_TEXT_RE =
  /\b(password|passcode|2fa|two-factor|one-time\s+code|otp|cvv|credit\s+card|bank\s+login)\b/i;

export function classifyComputerActionRisk(
  action: ComputerActionRequest,
  appId: string,
): ComputerRiskTier {
  const targetApp = appId || action.window?.app || action.app || "";
  const targetTitle = action.window?.title;

  if (
    isLockScreenWindow(targetApp, targetTitle) ||
    isBlockedAppOrWindow(targetApp, targetTitle)
  ) {
    return "handoff";
  }

  switch (action.action) {
    case "list_apps":
    case "list_windows":
    case "get_window":
    case "stop_audio_recording":
      return "always_allow";

    case "launch_app":
      return "always_confirm";

    case "start_audio_recording":
      return "always_confirm";

    case "press_key": {
      if (action.key) {
        const validation = validateKeyCombo(action.key);
        if (!validation.ok) {
          return "always_confirm";
        }
        if (HIGH_RISK_KEY_COMBOS.has(validation.normalized)) {
          return "always_confirm";
        }
      }
      return "pre_approvable";
    }

    case "perform_secondary_action": {
      if (
        action.secondary_action &&
        DESTRUCTIVE_SECONDARY_ACTION_RE.test(action.secondary_action)
      ) {
        return "always_confirm";
      }
      return "pre_approvable";
    }

    case "type_text":
    case "set_value": {
      // Match the backend's field precedence. A conflicting secondary field
      // must not dilute the handoff policy for a sensitive payload.
      const textPayload = action.action === "set_value" ? action.value ?? action.text : action.text;
      const otherField = action.action === "set_value" ? action.text : action.value;
      if ([textPayload, otherField].some((text) => text && SENSITIVE_HANDOFF_TEXT_RE.test(text))) {
        return "handoff";
      }
      return "pre_approvable";
    }

    case "get_window_state":
    case "activate_window":
    case "click":
    case "scroll":
    case "drag":
      return "pre_approvable";

    default:
      return "always_confirm";
  }
}

// ---------------------------------------------------------------------------
// Observation Freshness Tracker (Observe -> Act -> Refresh)
// ---------------------------------------------------------------------------

export interface ComputerObservationEntry {
  readonly screenshotId: string | undefined;
  readonly elementCount: number;
  readonly observedAt: number;
}

export type ObservationValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly errorCode: number; readonly error: string };

export class ComputerObservationTracker {
  private readonly entries = new Map<number, ComputerObservationEntry>();

  recordObservation(windowId: number, screenshotId: string | undefined, elementCount: number): void {
    this.entries.set(windowId, {
      screenshotId,
      elementCount: Math.max(0, Math.floor(elementCount)),
      observedAt: Date.now(),
    });
  }

  getObservation(windowId: number): ComputerObservationEntry | undefined {
    return this.entries.get(windowId);
  }

  validateAction(
    windowId: number,
    screenshotId?: string,
    elementIndex?: number,
  ): ObservationValidationResult {
    const needsCheck = screenshotId !== undefined || elementIndex !== undefined;
    if (!needsCheck) {
      return { ok: true };
    }
    const latest = this.entries.get(windowId);
    if (!latest) {
      return {
        ok: false,
        errorCode: COMPUTER_ERROR_CODES.STALE_STATE,
        error: "Window state has not been observed or was invalidated; call get_window_state first",
      };
    }
    if (screenshotId !== undefined && latest.screenshotId !== screenshotId) {
      return {
        ok: false,
        errorCode: COMPUTER_ERROR_CODES.STALE_STATE,
        error: latest.screenshotId === undefined
          ? "The latest observation has no screenshot. Refresh with get_window_state."
          : `Stale screenshotId "${screenshotId}"; latest observation is "${latest.screenshotId}". Refresh with get_window_state.`,
      };
    }
    if (elementIndex !== undefined) {
      if (
        !Number.isInteger(elementIndex) ||
        elementIndex < 0 ||
        elementIndex >= latest.elementCount
      ) {
        return {
          ok: false,
          errorCode: COMPUTER_ERROR_CODES.STALE_STATE,
          error: `Element index ${String(elementIndex)} is out of bounds for the current observation (${latest.elementCount} elements).`,
        };
      }
    }
    return { ok: true };
  }

  invalidate(windowId?: number): void {
    if (windowId === undefined) {
      this.entries.clear();
      return;
    }
    this.entries.delete(windowId);
  }

  clear(): void {
    this.entries.clear();
  }
}
