/**
 * Shared types and action schemas for Zenshi's cross-platform Computer Use subsystem.
 */

export type ComputerPlatform = "win32" | "darwin" | "linux";

export type ComputerActionName =
  | "list_apps"
  | "list_windows"
  | "get_window"
  | "launch_app"
  | "activate_window"
  | "get_window_state"
  | "click"
  | "press_key"
  | "type_text"
  | "scroll"
  | "set_value"
  | "drag"
  | "perform_secondary_action"
  | "start_audio_recording"
  | "stop_audio_recording";

export type ComputerMouseButton = "left" | "right" | "middle" | "l" | "r" | "m";

export type ComputerSoundMode =
  | "foregroundClicks"
  | "foregroundAndBackgroundClicks"
  | "off";

export type ComputerMessagesReadPolicy =
  | "allowAll"
  | "allowUnconfigured"
  | "askPerChat";

export type ComputerApprovalDecision =
  | "allow_once"
  | "always_allow"
  | "deny";

export type ComputerPermissionState = "granted" | "pending" | "denied" | "unsupported";

export type ComputerRiskTier =
  | "handoff"
  | "always_confirm"
  | "pre_approvable"
  | "always_allow";

export const COMPUTER_APPROVAL_TIMEOUT_MS = 300_000;

export const COMPUTER_ERROR_CODES = {
  BUSY: -32000,
  DENIED: -32001,
  PENDING_PERMISSION: -32002,
  APPROVAL_TIMEOUT: -32003,
  LOCKED: -32004,
  DISALLOWED_KEY: -32005,
  BLOCKED_APP: -32006,
  STALE_STATE: -32007,
  UNSUPPORTED: -32008,
} as const;

export interface ComputerWindow {
  readonly app: string;
  readonly id: number;
  readonly title?: string;
}

export interface ComputerAppEntry {
  readonly id: string;
  readonly displayName?: string;
  readonly isRunning?: boolean;
  readonly lastUsedDate?: string;
  readonly useCount?: number;
  readonly windows: readonly ComputerWindow[];
}

export interface ComputerScreenshot {
  readonly id: string;
  readonly url: string;
  readonly zIndex: number;
  readonly width?: number;
  readonly height?: number;
  readonly originX?: number;
  readonly originY?: number;
}

export interface ComputerAccessibilityState {
  readonly tree: string;
  readonly focused_element?: string;
  readonly selected_text?: string;
  readonly selected_elements?: readonly string[];
  readonly document_text?: string;
}

export interface ComputerWindowState {
  readonly window: ComputerWindow;
  readonly accessibility: ComputerAccessibilityState | null;
  readonly screenshots: readonly ComputerScreenshot[];
}

export interface ComputerActionRequest {
  readonly action: ComputerActionName;
  readonly sessionId?: string;
  readonly turnId?: string;
  readonly app?: string;
  readonly id?: number;
  readonly window?: ComputerWindow;
  readonly include_screenshot?: boolean;
  readonly include_text?: boolean;
  readonly element_index?: number;
  readonly x?: number;
  readonly y?: number;
  readonly from_x?: number;
  readonly from_y?: number;
  readonly to_x?: number;
  readonly to_y?: number;
  readonly scrollX?: number;
  readonly scrollY?: number;
  readonly screenshotId?: string;
  readonly mouse_button?: ComputerMouseButton;
  readonly click_count?: number;
  readonly key?: string;
  readonly text?: string;
  readonly value?: string;
  readonly secondary_action?: string;
  readonly max_duration_ms?: number;
}

export interface ComputerActionResult {
  readonly ok: boolean;
  readonly action: ComputerActionName;
  readonly data?: unknown;
  readonly screenshotUrl?: string;
  readonly errorCode?: number;
  readonly error?: string;
  readonly riskTier?: ComputerRiskTier;
  readonly requiresHandoff?: boolean;
}

export interface ComputerOfficeControlSettings {
  readonly excel: boolean;
  readonly powerpoint: boolean;
  readonly word: boolean;
}

export interface ComputerOverlayStrings {
  readonly usingComputer: string;
  readonly escToCancel: string;
}

export interface ComputerUseSettings {
  readonly enabled: boolean;
  readonly alwaysAllowedAppIds: readonly string[];
  readonly soundMode: ComputerSoundMode;
  readonly alwaysHidePip: boolean;
  readonly animateOverlay: boolean;
  readonly accentColor: string;
  readonly lockedUseEnabled: boolean;
  readonly appshotsEnabled: boolean;
  readonly audioEnabled: boolean;
  readonly messagesReadPolicy: ComputerMessagesReadPolicy;
  readonly officeLiveControl: ComputerOfficeControlSettings;
  readonly strings?: ComputerOverlayStrings;
}

export const DEFAULT_COMPUTER_USE_SETTINGS: ComputerUseSettings = {
  enabled: false,
  alwaysAllowedAppIds: [],
  soundMode: "foregroundClicks",
  alwaysHidePip: false,
  animateOverlay: true,
  accentColor: "#3a83f7",
  lockedUseEnabled: false,
  appshotsEnabled: false,
  audioEnabled: false,
  messagesReadPolicy: "askPerChat",
  officeLiveControl: {
    excel: false,
    powerpoint: false,
    word: false,
  },
};

export interface ComputerCursorState {
  readonly isActive: boolean;
  readonly x: number;
  readonly y: number;
}

export type ComputerOverlayPhase =
  | "idle"
  | "observing"
  | "waiting"
  | "operating"
  | "thinking"
  | "stopped"
  | "ended";

export interface ComputerOverlayState {
  readonly active: boolean;
  readonly phase?: ComputerOverlayPhase;
  readonly action?: ComputerActionName;
  readonly escapeRegistered?: boolean;
  readonly animate?: boolean;
  readonly sessionId?: string;
  readonly appId?: string;
  readonly appName?: string;
  readonly actionLabel?: string;
  readonly accentColor: string;
  readonly usingLabel: string;
  readonly customUsingLabel?: string;
  readonly escLabel: string;
  readonly pipHidden: boolean;
  readonly placement: "top-end" | "top-start" | "bottom-end" | "bottom-start";
  readonly cursor: ComputerCursorState;
}

export interface ComputerApprovalRequestEvent {
  readonly requestId: string;
  readonly sessionId?: string;
  readonly appId: string;
  readonly appDisplayName: string;
  readonly action: ComputerActionName;
  readonly riskTier: ComputerRiskTier;
  readonly reason: string;
  readonly timeoutMs: number;
  readonly createdAt: number;
}

export interface ComputerRuntimeSnapshot {
  readonly platform: ComputerPlatform;
  readonly permission: ComputerPermissionState;
  readonly active: boolean;
  readonly busy: boolean;
  readonly audioRecording: boolean;
  readonly soundModeSupported: boolean;
  readonly lockedUseSupported: boolean;
  readonly messagesSupported: boolean;
  readonly nativePipeAvailable: boolean;
  readonly settings: ComputerUseSettings;
  readonly overlay: ComputerOverlayState;
  readonly pendingApprovals: readonly ComputerApprovalRequestEvent[];
}
