/**
 * Cross-platform Computer Use runtime controller for Zenshi Desktop.
 *
 * Manages persisted settings, single-active-request mutex, 300s reverse
 * approval bridge, execution-scoped Escape emergency stop hotkey,
 * transparent click-through overlay HUD window, and OS-native window/input
 * backends (Win32 PowerShell/UIA, macOS osascript, Linux wmctrl/xdotool).
 */

import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { ComputerDesktopOverlay } from "./computer-overlay.js";
import { computerActionLabel, computerStatusText } from "../shared/computer-overlay.js";
import {
  COMPUTER_APPROVAL_TIMEOUT_MS,
  COMPUTER_ERROR_CODES,
  type ComputerAccessibilityState,
  type ComputerActionName,
  type ComputerActionRequest,
  type ComputerActionResult,
  type ComputerAppEntry,
  type ComputerApprovalDecision,
  type ComputerApprovalRequestEvent,
  type ComputerOverlayState,
  type ComputerPermissionState,
  type ComputerPlatform,
  type ComputerRiskTier,
  type ComputerRuntimeSnapshot,
  type ComputerScreenshot,
  type ComputerUseSettings,
  type ComputerWindow,
  type ComputerWindowState,
} from "../shared/computer-types.js";
import {
  classifyComputerActionRisk,
  ComputerObservationTracker,
  getComputerUseConfigPath,
  isBlockedAppOrWindow,
  isLockScreenWindow,
  loadComputerUseSettings,
  normalizeComputerUseSettings,
  resolveWin32VirtualKey,
  saveComputerUseSettings,
  validateKeyCombo,
} from "./computer-policy.js";
import {
  DARWIN_LIST_WINDOWS,
  DARWIN_TYPE_TEXT,
  LINUX_TYPE_TEXT,
  parseX11Windows,
  validComputerText,
  WIN32_TYPE_TEXT_PS,
} from "./computer-text-input.js";

// ---------------------------------------------------------------------------
// Lazy Electron Runtime Loader (safe in headless / unit test contexts)
// ---------------------------------------------------------------------------

interface ElectronDesktopCapturerSource {
  readonly id: string;
  readonly name: string;
  readonly display_id?: string;
  readonly thumbnail: {
    toDataURL(): string;
    getSize(): { readonly width: number; readonly height: number };
    isEmpty(): boolean;
  };
}

interface ElectronRuntime {
  readonly BrowserWindow?: typeof Electron.BrowserWindow;
  readonly desktopCapturer?: {
    getSources(opts: {
      types: ("window" | "screen")[];
      thumbnailSize?: { width: number; height: number };
    }): Promise<ElectronDesktopCapturerSource[]>;
  };
  readonly globalShortcut?: {
    register(accelerator: string, callback: () => void): boolean;
    unregister(accelerator: string): void;
    isRegistered(accelerator: string): boolean;
  };
  readonly screen?: Electron.Screen;
  readonly systemPreferences?: {
    getMediaAccessStatus?(mediaType: string): string;
    isTrustedAccessibilityClient?(prompt: boolean): boolean;
  };
  readonly app?: {
    isReady?(): boolean;
    getLocale?(): string;
  };
}

let cachedElectron: ElectronRuntime | null | undefined;
const runtimeRequire = createRequire(import.meta.url);

function getElectronRuntime(): ElectronRuntime | null {
  if (cachedElectron !== undefined) return cachedElectron;
  try {
    const mod = runtimeRequire("electron") as unknown;
    if (mod && typeof mod === "object") {
      cachedElectron = mod as ElectronRuntime;
      return cachedElectron;
    }
  } catch {
    // Running outside Electron (e.g. Node unit tests)
  }
  cachedElectron = null;
  return null;
}

// ---------------------------------------------------------------------------
// Safe Subprocess Helpers
// ---------------------------------------------------------------------------

function execFileText(
  command: string,
  args: readonly string[],
  options: {
    readonly timeoutMs?: number;
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly signal?: AbortSignal;
  } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      [...args],
      {
        windowsHide: true,
        timeout: options.timeoutMs ?? 12_000,
        maxBuffer: 8 * 1024 * 1024,
        ...(options.env ? { env: { ...process.env, ...options.env } } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      },
      (err, stdout) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(typeof stdout === "string" ? stdout : String(stdout));
      },
    );
  });
}

function runPowerShell(
  script: string,
  envVars: Readonly<Record<string, string>> = {},
  timeoutMs = 12_000,
  signal?: AbortSignal,
): Promise<string> {
  return execFileText(
    "powershell.exe",
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
    { timeoutMs, env: envVars, ...(signal ? { signal } : {}) },
  );
}

// ---------------------------------------------------------------------------
// Cross-platform OS Backend Helpers
// ---------------------------------------------------------------------------

const WIN32_ENUM_WINDOWS_PS = `
Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public class ZenshiWinEnum {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc proc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  public class WinItem { public long Id; public string App; public string Title; }
  public static List<WinItem> List() {
    var list = new List<WinItem>();
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd)) return true;
      int len = GetWindowTextLength(hWnd);
      if (len <= 0) return true;
      var sb = new StringBuilder(len + 1);
      GetWindowText(hWnd, sb, sb.Capacity);
      string title = sb.ToString().Trim();
      if (string.IsNullOrEmpty(title)) return true;
      uint pid = 0;
      GetWindowThreadProcessId(hWnd, out pid);
      string appName = "unknown";
      try {
        var proc = System.Diagnostics.Process.GetProcessById((int)pid);
        appName = proc.ProcessName;
      } catch {}
      list.Add(new WinItem { Id = hWnd.ToInt64(), App = appName, Title = title });
      return true;
    }, IntPtr.Zero);
    return list;
  }
}
"@
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[ZenshiWinEnum]::List() | ConvertTo-Json -Compress
`;

const WIN32_ACTIVATE_WINDOW_PS = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class ZenshiWinFocus {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
}
"@
$hwnd = [IntPtr]::new([Int64]$env:ZENSHI_CU_HWND)
if ([ZenshiWinFocus]::IsIconic($hwnd)) { [ZenshiWinFocus]::ShowWindow($hwnd, 9) | Out-Null }
$ok = [ZenshiWinFocus]::SetForegroundWindow($hwnd)
if ($ok) { Write-Output "ok" } else { Write-Output "warn" }
`;

const WIN32_UIA_TREE_PS = `
Add-Type -AssemblyName UIAutomationClient -ErrorAction SilentlyContinue
Add-Type -AssemblyName UIAutomationTypes -ErrorAction SilentlyContinue
$hwnd = [IntPtr]::new([Int64]$env:ZENSHI_CU_HWND)
try {
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  $cond = [System.Windows.Automation.Condition]::TrueCondition
  $els = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
  $lines = New-Object System.Collections.Generic.List[string]
  $max = [Math]::Min($els.Count, 80)
  for ($i = 0; $i -lt $max; $i++) {
    $el = $els.Item($i)
    $name = ($el.Current.Name -replace "\`r|\`n", " ").Trim()
    $ctrl = $el.Current.ControlType.ProgrammaticName
    if ($name.Length -gt 0 -or $ctrl -match "Button|Edit|Text|Document|ComboBox|CheckBox|TabItem") {
      $lines.Add("[$i] $ctrl \`"$name\`"")
    }
  }
  $focused = ""
  try {
    $f = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($f) { $focused = ($f.Current.Name -replace "\`r|\`n", " ").Trim() }
  } catch {}
  @{ tree = ($lines -join "\`n"); focused_element = $focused; count = $max } | ConvertTo-Json -Compress
} catch {
  @{ tree = ""; focused_element = ""; count = 0 } | ConvertTo-Json -Compress
}
`;

const WIN32_MOUSE_CLICK_PS = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class ZenshiMouse {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);
}
"@
$x = [int]$env:ZENSHI_CU_X
$y = [int]$env:ZENSHI_CU_Y
$btn = $env:ZENSHI_CU_BTN
$count = [int]$env:ZENSHI_CU_COUNT
if ($count -lt 1) { $count = 1 }
[ZenshiMouse]::SetCursorPos($x, $y) | Out-Null
$down = 0x0002; $up = 0x0004
if ($btn -eq "right") { $down = 0x0008; $up = 0x0010 }
elseif ($btn -eq "middle") { $down = 0x0020; $up = 0x0040 }
for ($i = 0; $i -lt $count; $i++) {
  [ZenshiMouse]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
  [ZenshiMouse]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
  if ($i + 1 -lt $count) { Start-Sleep -Milliseconds 60 }
}
Write-Output "ok"
`;

const WIN32_MOUSE_SCROLL_PS = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class ZenshiScroll {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);
}
"@
if ($env:ZENSHI_CU_X -and $env:ZENSHI_CU_Y) {
  [ZenshiScroll]::SetCursorPos([int]$env:ZENSHI_CU_X, [int]$env:ZENSHI_CU_Y) | Out-Null
}
$sy = [int]$env:ZENSHI_CU_SY
$sx = [int]$env:ZENSHI_CU_SX
if ($sy -ne 0) { [ZenshiScroll]::mouse_event(0x0800, 0, 0, $sy, [UIntPtr]::Zero) }
if ($sx -ne 0) { [ZenshiScroll]::mouse_event(0x01000, 0, 0, $sx, [UIntPtr]::Zero) }
Write-Output "ok"
`;

const WIN32_MOUSE_DRAG_PS = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class ZenshiDrag {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);
}
"@
$fx = [int]$env:ZENSHI_CU_FX; $fy = [int]$env:ZENSHI_CU_FY
$tx = [int]$env:ZENSHI_CU_TX; $ty = [int]$env:ZENSHI_CU_TY
[ZenshiDrag]::SetCursorPos($fx, $fy) | Out-Null
[ZenshiDrag]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 40
$steps = 10
for ($i = 1; $i -le $steps; $i++) {
  $nx = [int]($fx + ($tx - $fx) * ($i / $steps))
  $ny = [int]($fy + ($ty - $fy) * ($i / $steps))
  [ZenshiDrag]::SetCursorPos($nx, $ny) | Out-Null
  Start-Sleep -Milliseconds 16
}
[ZenshiDrag]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
Write-Output "ok"
`;

// A killed native helper cannot run a finally block. This independent cleanup only
// emits releases for the button or keys owned by the interrupted action.
const WIN32_RELEASE_INPUT_PS = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class ZenshiRelease {
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, int dx, int dy, int data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
}
"@
if ($env:ZENSHI_CU_BUTTON_UP) {
  [ZenshiRelease]::mouse_event([uint32]$env:ZENSHI_CU_BUTTON_UP, 0, 0, 0, [UIntPtr]::Zero)
} else {
  foreach ($vk in ($env:ZENSHI_CU_KEYS_UP -split ',')) {
    [ZenshiRelease]::keybd_event([byte]$vk, 0, 2, [UIntPtr]::Zero)
  }
}
`;

const WIN32_KEY_COMBO_PS = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class ZenshiKey {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
}
"@
$vks = $env:ZENSHI_CU_VKS -split "," | Where-Object { $_ -match "^\\d+$" } | ForEach-Object { [byte][int]$_ }
foreach ($vk in $vks) {
  [ZenshiKey]::keybd_event($vk, 0, 0, [UIntPtr]::Zero)
}
Start-Sleep -Milliseconds 30
for ($i = $vks.Count - 1; $i -ge 0; $i--) {
  [ZenshiKey]::keybd_event($vks[$i], 0, 2, [UIntPtr]::Zero)
}
Write-Output "ok"
`;

const WIN32_SET_VALUE_PS = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$hwnd = [IntPtr]::new([Int64]$env:ZENSHI_CU_HWND)
$idx = [int]$env:ZENSHI_CU_IDX
$val = [string]$env:ZENSHI_CU_VALUE
$root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
$els = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
if ($idx -lt 0 -or $idx -ge $els.Count) { throw "Element index out of bounds" }
$el = $els.Item($idx)
$vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
if ($el.Current.IsPassword -or !$el.Current.IsEnabled -or !$vp -or $vp.Current.IsReadOnly) { return 'unsupported' }
$vp.SetValue($val)
Write-Output 'ok'
`;

const WIN32_SECONDARY_ACTION_PS = `
Add-Type -AssemblyName UIAutomationClient -ErrorAction SilentlyContinue
Add-Type -AssemblyName UIAutomationTypes -ErrorAction SilentlyContinue
$hwnd = [IntPtr]::new([Int64]$env:ZENSHI_CU_HWND)
$idx = [int]$env:ZENSHI_CU_IDX
$act = ($env:ZENSHI_CU_ACT).ToLowerInvariant()
$root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
$els = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
if ($idx -lt 0 -or $idx -ge $els.Count) { throw "Element index out of bounds" }
$el = $els.Item($idx)
if ($act -eq "invoke" -or $act -eq "press") {
  $p = $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
  $p.Invoke()
} elseif ($act -eq "toggle") {
  $p = $el.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
  $p.Toggle()
} elseif ($act -eq "expand") {
  $p = $el.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
  $p.Expand()
} elseif ($act -eq "collapse") {
  $p = $el.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
  $p.Collapse()
} elseif ($act -eq "select") {
  $p = $el.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
  $p.Select()
} else {
  $el.SetFocus()
}
Write-Output "ok"
`;

function normalizeMouseButton(raw?: string): "left" | "right" | "middle" {
  const lower = (raw ?? "left").trim().toLowerCase();
  if (lower === "right" || lower === "r") return "right";
  if (lower === "middle" || lower === "m") return "middle";
  return "left";
}

// ---------------------------------------------------------------------------
// ComputerController
// ---------------------------------------------------------------------------

export interface ComputerControllerOptions {
  readonly configPath?: string;
  readonly platform?: ComputerPlatform;
  readonly approvalTimeoutMs?: number;
  readonly onCancelApprovals?: (sessionId?: string) => void;
  readonly getAppearance?: () => { locale?: string; reducedMotion?: boolean; theme?: "dark" | "light" | "system" };
  readonly getAppDisplayId?: () => number | undefined;
  readonly onOverlayChange?: (overlay: ComputerOverlayState) => void;
  readonly onApprovalRequest?: (event: ComputerApprovalRequestEvent) => void;
  readonly onStateChange?: (snapshot: ComputerRuntimeSnapshot) => void;
}

interface PendingApprovalEntry {
  readonly event: ComputerApprovalRequestEvent;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly resolve: (decision: ComputerApprovalDecision) => void;
}

// Some tools populate every optional field. A zero handle is a placeholder, but an
// element index or coordinate of zero on an input action is meaningful.
function observationTarget(req: ComputerActionRequest) {
  const app = req.window?.app?.trim() || req.app?.trim() || "";
  const id = req.window?.id || req.id || 0;
  return { app, id };
}

const MUTATING_ACTIONS = new Set<ComputerActionName>([
  "launch_app",
  "activate_window",
  "click",
  "press_key",
  "type_text",
  "scroll",
  "set_value",
  "drag",
  "perform_secondary_action",
]);

export class ComputerController {
  private readonly configPath: string;
  private readonly platform: ComputerPlatform;
  private readonly approvalTimeoutMs: number;
  private readonly onCancelApprovals?: (sessionId?: string) => void;
  private readonly onOverlayChange: ((overlay: ComputerOverlayState) => void) | undefined;
  private readonly onApprovalRequest: ((event: ComputerApprovalRequestEvent) => void) | undefined;
  private readonly onStateChange: ((snapshot: ComputerRuntimeSnapshot) => void) | undefined;

  private settings: ComputerUseSettings;
  private readonly observationTracker = new ComputerObservationTracker();
  private readonly pendingApprovals = new Map<string, PendingApprovalEntry>();
  private readonly sessionAllowedApps = new Map<string, Set<string>>();

  private active = false;
  private busy = false;
  private activeSessionId: string | undefined;
  private activeAbortController: AbortController | null = null;
  private readonly turns = new Map<string, string>();
  private readonly stoppedSessions = new Set<string>();
  private inputDrained: Promise<void> = Promise.resolve();
  private escapeRegistered = false;
  private readonly getAppearance: ComputerControllerOptions["getAppearance"];
  private readonly getAppDisplayId: ComputerControllerOptions["getAppDisplayId"];
  private desktopOverlay?: ComputerDesktopOverlay;
  private overlayState: ComputerOverlayState;
  private audioRecording = false;
  private audioTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(options: ComputerControllerOptions = {}) {
    this.configPath = options.configPath ?? getComputerUseConfigPath();
    this.platform =
      options.platform ??
      (process.platform === "darwin" || process.platform === "linux"
        ? process.platform
        : "win32");
    this.approvalTimeoutMs = options.approvalTimeoutMs ?? COMPUTER_APPROVAL_TIMEOUT_MS;
    this.onCancelApprovals = options.onCancelApprovals;
    this.getAppearance = options.getAppearance;
    this.getAppDisplayId = options.getAppDisplayId;
    this.onOverlayChange = options.onOverlayChange;
    this.onApprovalRequest = options.onApprovalRequest;
    this.onStateChange = options.onStateChange;

    this.settings = loadComputerUseSettings(this.configPath);
    this.overlayState = {
      active: false,
      phase: "idle",
      accentColor: this.settings.accentColor,
      usingLabel: this.settings.strings?.usingComputer ?? "Zenshi is using your computer",
      escapeRegistered: false,
      escLabel: "",
      pipHidden: this.settings.alwaysHidePip,
      placement: "top-end",
      cursor: { isActive: false, x: 0, y: 0 },
    };
  }

  // -------------------------------------------------------------------------
  // Public Settings & State API
  // -------------------------------------------------------------------------

  getSettings(): ComputerUseSettings {
    return {
      ...this.settings,
      alwaysAllowedAppIds: [...this.settings.alwaysAllowedAppIds],
      officeLiveControl: { ...this.settings.officeLiveControl },
      ...(this.settings.strings ? { strings: { ...this.settings.strings } } : {}),
    };
  }

  updateSettings(partial: Partial<ComputerUseSettings>): ComputerRuntimeSnapshot {
    const next = normalizeComputerUseSettings(partial, this.settings);
    this.settings = saveComputerUseSettings(next, this.configPath);
    if (!this.settings.enabled) {
      if (this.active) return this.stop();
      this.onCancelApprovals?.();
    }
    this.updateOverlay({
      accentColor: this.settings.accentColor,
      pipHidden: this.settings.alwaysHidePip,
    });
    this.emitStateChanged();
    return this.getSnapshot();
  }

  removeAppApproval(appId: string): ComputerRuntimeSnapshot {
    const target = appId.trim().toLowerCase();
    const filtered = this.settings.alwaysAllowedAppIds.filter(
      (id) => id.trim().toLowerCase() !== target,
    );
    return this.updateSettings({ alwaysAllowedAppIds: filtered });
  }

  setOverlayVisibility(hidden: boolean): ComputerRuntimeSnapshot {
    this.updateOverlay({ pipHidden: Boolean(hidden) });
    this.emitStateChanged();
    return this.getSnapshot();
  }

  getPermissionState(): ComputerPermissionState {
    if (this.platform === "win32" || this.platform === "linux") {
      return "granted";
    }
    const electron = getElectronRuntime();
    const sysPrefs = electron?.systemPreferences;
    if (!sysPrefs) return "pending";
    try {
      const screenStatus = sysPrefs.getMediaAccessStatus?.("screen");
      const accessibilityOk = sysPrefs.isTrustedAccessibilityClient?.(false) ?? false;
      if (screenStatus === "granted" && accessibilityOk) return "granted";
      if (screenStatus === "denied" || screenStatus === "restricted") return "denied";
      return "pending";
    } catch {
      return "pending";
    }
  }

  async requestPermissions(): Promise<{ readonly permission: ComputerPermissionState }> {
    if (this.platform === "win32" || this.platform === "linux") {
      return { permission: "granted" };
    }
    const electron = getElectronRuntime();
    try {
      electron?.systemPreferences?.isTrustedAccessibilityClient?.(true);
    } catch {
      // Ignore permission prompt failures
    }
    const permission = this.getPermissionState();
    this.emitStateChanged();
    return { permission };
  }

  getSnapshot(): ComputerRuntimeSnapshot {
    return {
      platform: this.platform,
      permission: this.getPermissionState(),
      active: this.active,
      busy: this.busy,
      audioRecording: this.audioRecording,
      soundModeSupported: this.platform === "darwin" || this.platform === "win32",
      lockedUseSupported: this.platform === "win32" || this.platform === "darwin",
      messagesSupported: this.platform === "darwin",
      nativePipeAvailable: true,
      settings: this.getSettings(),
      overlay: this.overlayForApp(),
      pendingApprovals: [...this.pendingApprovals.values()].map((p) => p.event),
    };
  }

  // -------------------------------------------------------------------------
  // Approval Bridge (300s timeout, allow_once / always_allow / deny)
  // -------------------------------------------------------------------------

  async requestApproval(params: {
    readonly signal?: AbortSignal;
    readonly sessionId?: string;
    readonly appId: string;
    readonly appDisplayName?: string;
    readonly action: ComputerActionName;
    readonly riskTier: ComputerRiskTier;
    readonly reason: string;
  }): Promise<ComputerApprovalDecision> {
    const normalizedApp = params.appId.trim().toLowerCase();

    // Always-allowed persisted apps skip prompting for pre_approvable actions
    if (
      params.riskTier === "pre_approvable" &&
      normalizedApp &&
      this.settings.alwaysAllowedAppIds.some((id) => id.trim().toLowerCase() === normalizedApp)
    ) {
      return "always_allow";
    }

    // Per-session allow_once cache skips repeat prompts for pre_approvable actions
    if (params.riskTier === "pre_approvable" && params.sessionId && normalizedApp) {
      const allowedSet = this.sessionAllowedApps.get(params.sessionId);
      if (allowedSet?.has(normalizedApp)) {
        return "allow_once";
      }
    }

    const requestId = `cu_apr_${crypto.randomBytes(6).toString("hex")}`;
    const event: ComputerApprovalRequestEvent = {
      requestId,
      ...(params.sessionId ? { sessionId: params.sessionId } : {}),
      appId: params.appId,
      appDisplayName: params.appDisplayName ?? (params.appId || "Desktop"),
      action: params.action,
      riskTier: params.riskTier,
      reason: params.reason,
      timeoutMs: this.approvalTimeoutMs,
      createdAt: Date.now(),
    };

    const decision = await new Promise<ComputerApprovalDecision>((resolve) => {
      const timer = setTimeout(() => {
        if (this.pendingApprovals.delete(requestId)) {
          this.emitStateChanged();
          resolve("deny");
        }
      }, this.approvalTimeoutMs);
      if (typeof timer.unref === "function") {
        timer.unref();
      }
      this.pendingApprovals.set(requestId, { event, timer, resolve });
      this.onApprovalRequest?.(event);
      this.emitStateChanged();
    });

    // A stop can win after the user clicked Allow but before this continuation runs.
    if (params.signal?.aborted) return "deny";
    if (decision === "allow_once" && params.sessionId && normalizedApp) {
      let set = this.sessionAllowedApps.get(params.sessionId);
      if (!set) {
        set = new Set<string>();
        this.sessionAllowedApps.set(params.sessionId, set);
      }
      set.add(normalizedApp);
    } else if (decision === "always_allow" && params.appId.trim()) {
      const exists = this.settings.alwaysAllowedAppIds.some(
        (id) => id.trim().toLowerCase() === normalizedApp,
      );
      if (!exists) {
        this.updateSettings({
          alwaysAllowedAppIds: [...this.settings.alwaysAllowedAppIds, params.appId.trim()],
        });
      }
    }

    return decision;
  }

  resolveApproval(
    requestId: string,
    decision: ComputerApprovalDecision,
  ): { readonly ok: boolean } {
    const entry = this.pendingApprovals.get(requestId);
    if (!entry) {
      return { ok: false };
    }
    clearTimeout(entry.timer);
    this.pendingApprovals.delete(requestId);
    entry.resolve(decision);
    this.emitStateChanged();
    return { ok: true };
  }

  private rejectAllPendingApprovals(sessionId?: string): void {
    let changed = false;
    for (const [requestId, entry] of [...this.pendingApprovals.entries()]) {
      if (sessionId && entry.event.sessionId !== sessionId) {
        continue;
      }
      clearTimeout(entry.timer);
      this.pendingApprovals.delete(requestId);
      entry.resolve("deny");
      changed = true;
    }
    if (changed) {
      this.emitStateChanged();
    }
  }

  // -------------------------------------------------------------------------
  // Escape Emergency-Stop Hotkey & Click-Through Overlay HUD
  // -------------------------------------------------------------------------

  private registerEscapeHotkey(): void {
    if (this.escapeRegistered || process.env["ZENSHI_DISABLE_GLOBAL_SHORTCUTS"] === "1") return;
    const gs = getElectronRuntime()?.globalShortcut;
    if (!gs) return;
    try {
      this.escapeRegistered = gs.register("Escape", () => {
        if (this.escapeRegistered) this.stop();
      });
    } catch {
      // The desktop button is independent of OS shortcut availability.
      this.escapeRegistered = false;
    }
  }

  private unregisterEscapeHotkey(): void {
    if (!this.escapeRegistered) return;
    this.escapeRegistered = false;
    const gs = getElectronRuntime()?.globalShortcut;
    if (!gs) return;
    try {
      gs.unregister("Escape");
    } catch {
      // Ignore
    }
  }

  private waitForOverlay(): Promise<boolean> {
    // Node-only tests and non-Electron callers have no native windows.
    return this.desktopOverlay?.waitUntilVisible()
      ?? Promise.resolve(!process.versions.electron && !getElectronRuntime());
  }

  private updateOverlay(patch: Partial<ComputerOverlayState>): void {
    const runtime = getElectronRuntime();
    const appearance = this.getAppearance?.();
    const locale = appearance?.locale && appearance.locale !== "system"
      ? appearance.locale : runtime?.app?.getLocale?.();
    const isZh = locale?.startsWith("zh") ?? false;
    const active = patch.active ?? this.overlayState.active;
    const phase = patch.phase ?? this.overlayState.phase ?? (active ? "operating" : "idle");
    const action = active ? patch.action ?? this.overlayState.action : undefined;
    const escapeRegistered = active && this.escapeRegistered;
    this.overlayState = {
      ...this.overlayState,
      ...patch,
      phase,
      action,
      actionLabel: action && phase !== "thinking" ? computerActionLabel(action, isZh) : undefined,
      animate: this.settings.animateOverlay && !appearance?.reducedMotion,
      escapeRegistered,
      usingLabel: phase === "operating" && this.settings.strings?.usingComputer
        ? this.settings.strings.usingComputer : computerStatusText(phase, isZh),
      customUsingLabel: this.settings.strings?.usingComputer,
      escLabel: escapeRegistered
        ? this.settings.strings?.escToCancel ?? (isZh ? "按 Esc 停止" : "Esc to stop") : "",
      cursor: patch.cursor ?? this.overlayState.cursor,
      ...(!active ? {
        appName: undefined, appId: undefined, sessionId: undefined,
        pipHidden: this.settings.alwaysHidePip,
      } : {}),
    };
    if (!active || this.disposed) {
      this.desktopOverlay?.destroy();
      this.desktopOverlay = undefined;
    } else if (runtime && runtime.app?.isReady?.() !== false && runtime.BrowserWindow && runtime.screen) {
      this.desktopOverlay ??= new ComputerDesktopOverlay(
        { BrowserWindow: runtime.BrowserWindow, screen: runtime.screen },
        this.platform,
        () => this.stop(),
      );
      this.desktopOverlay.update(this.overlayState, isZh, appearance?.theme);
    }
    this.emitOverlayChanged();
  }

  private lastAppPipHidden?: boolean;

  refreshAppDisplay(): void {
    if (this.overlayState.active && !this.disposed && this.lastAppPipHidden !== this.overlayForApp().pipHidden) {
      this.emitOverlayChanged();
    }
  }

  refreshPresentation(): void {
    if (this.overlayState.active && !this.disposed) this.updateOverlay({});
  }

  private overlayForApp(): ComputerOverlayState {
    // Suppress the duplicate only on the display carrying the native stop control.
    const display = this.desktopOverlay && this.getAppDisplayId?.();
    return {
      ...this.overlayState,
      pipHidden: this.overlayState.pipHidden || (display !== undefined && this.desktopOverlay?.isOnDisplay(display) === true),
      cursor: { ...this.overlayState.cursor },
    };
  }

  private emitOverlayChanged(): void {
    const overlay = this.overlayForApp();
    this.lastAppPipHidden = overlay.pipHidden;
    this.onOverlayChange?.(overlay);
  }

  private emitStateChanged(): void {
    this.onStateChange?.(this.getSnapshot());
  }

  // -------------------------------------------------------------------------
  // Lifecycle: stop / endTurn / dispose
  // -------------------------------------------------------------------------

  /** Only the desktop prompt owner may open a new turn, never a tool invocation. */
  beginTurn(sessionId: string, turnId: string): void {
    if (this.disposed || this.turns.get(sessionId) === turnId) return;
    this.endTurn(sessionId);
    this.turns.set(sessionId, turnId);
  }

  canReviewExternalInput(sessionId: string, turnId: string): boolean {
    return !this.disposed && this.settings.enabled && this.getPermissionState() === "granted" &&
      (!this.active || this.activeSessionId === sessionId) &&
      this.turns.get(sessionId) === turnId && !this.stoppedSessions.has(sessionId);
  }

  stop(sessionId?: string): ComputerRuntimeSnapshot {
    const owner = sessionId ?? this.activeSessionId;
    if (owner) this.stoppedSessions.add(owner);
    for (const { event } of this.pendingApprovals.values()) {
      if (event.sessionId && (!sessionId || event.sessionId === sessionId)) {
        this.stoppedSessions.add(event.sessionId);
      }
    }
    this.closeActivity(sessionId, "stopped");
    return this.getSnapshot();
  }

  private closeActivity(sessionId: string | undefined, phase: "stopped" | "ended"): void {
    if (sessionId) this.sessionAllowedApps.delete(sessionId);
    else this.sessionAllowedApps.clear();
    this.rejectAllPendingApprovals(sessionId);
    this.onCancelApprovals?.(phase === "stopped" ? sessionId ?? this.activeSessionId : sessionId);
    if (sessionId && this.activeSessionId !== sessionId) return;
    this.activeAbortController?.abort();
    this.activeAbortController = null;
    this.stopAudioTimer();
    this.audioRecording = false;
    this.busy = false;
    this.active = false;
    this.activeSessionId = undefined;
    this.observationTracker.clear();
    this.unregisterEscapeHotkey();
    this.updateOverlay({
      active: false,
      phase,
      cursor: { isActive: false, x: 0, y: 0 },
    });
    this.emitStateChanged();
  }

  endTurn(sessionId?: string): void {
    if (sessionId) {
      this.turns.delete(sessionId);
      this.stoppedSessions.delete(sessionId);
    } else {
      this.turns.clear();
      this.stoppedSessions.clear();
    }
    this.closeActivity(sessionId, "ended");
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.endTurn();
    this.desktopOverlay?.destroy();
    this.desktopOverlay = undefined;
  }

  private stopAudioTimer(): void {
    if (this.audioTimer) {
      clearTimeout(this.audioTimer);
      this.audioTimer = null;
    }
  }

  // -------------------------------------------------------------------------
  // Direct Helper Methods for IPC Endpoints
  // -------------------------------------------------------------------------

  async listWindows(): Promise<readonly ComputerWindow[]> {
    const res = await this.executeAction({ action: "list_windows" });
    if (res.ok && Array.isArray(res.data)) {
      return res.data as readonly ComputerWindow[];
    }
    return [];
  }

  async listApps(): Promise<readonly ComputerAppEntry[]> {
    const res = await this.executeAction({ action: "list_apps" });
    if (res.ok && Array.isArray(res.data)) {
      return res.data as readonly ComputerAppEntry[];
    }
    return [];
  }

  async getWindowState(params: {
    readonly window: ComputerWindow;
    readonly include_screenshot?: boolean;
    readonly include_text?: boolean;
  }): Promise<ComputerWindowState> {
    const res = await this.executeAction({
      action: "get_window_state",
      window: params.window,
      ...(params.include_screenshot !== undefined
        ? { include_screenshot: params.include_screenshot }
        : {}),
      ...(params.include_text !== undefined ? { include_text: params.include_text } : {}),
    });
    if (!res.ok) {
      throw new Error(res.error ?? "Failed to capture window state");
    }
    return res.data as ComputerWindowState;
  }

  // -------------------------------------------------------------------------
  // Main Action Dispatcher with Mutex, Policy & Approval Gates
  // -------------------------------------------------------------------------

  async executeAction(req: ComputerActionRequest): Promise<ComputerActionResult> {
    const isReadOnlyDiscovery =
      req.action === "list_windows" ||
      req.action === "list_apps" ||
      req.action === "get_window";
    const observing = isReadOnlyDiscovery || req.action === "get_window_state";

    // Only user-initiated discovery in Settings is allowed before opt-in.
    const managed = Boolean(req.sessionId || req.turnId);
    const needsAccess = managed || !isReadOnlyDiscovery;
    if (
      this.disposed ||
      (req.sessionId && this.stoppedSessions.has(req.sessionId)) ||
      (req.turnId && (!req.sessionId || this.turns.get(req.sessionId) !== req.turnId))
    ) {
      return {
        ok: false,
        action: req.action,
        errorCode: COMPUTER_ERROR_CODES.DENIED,
        error: "Computer Use stopped for this turn. Do not retry or switch to external automation.",
      };
    }
    if (needsAccess && !this.settings.enabled) {
      return {
        ok: false,
        action: req.action,
        errorCode: COMPUTER_ERROR_CODES.DENIED,
        error: "Computer Use is disabled. Enable it in Settings -> Computer Use.",
      };
    }

    // Gate 2: Single-active-request mutex
    if (this.busy || (this.active && this.activeSessionId !== req.sessionId)) {
      return {
        ok: false,
        action: req.action,
        errorCode: COMPUTER_ERROR_CODES.BUSY,
        error: "Computer Use helper already has an active request",
      };
    }

    // Gate 3: Permission check (darwin Screen Recording + Accessibility)
    if (needsAccess) {
      const permission = this.getPermissionState();
      if (permission === "denied" || permission === "unsupported") {
        return {
          ok: false,
          action: req.action,
          errorCode: COMPUTER_ERROR_CODES.DENIED,
          error: "OS permissions for Computer Use were denied",
        };
      }
      if (permission === "pending") {
        return {
          ok: false,
          action: req.action,
          errorCode: COMPUTER_ERROR_CODES.PENDING_PERMISSION,
          error: "Grant Screen Recording and Accessibility permissions in System Settings",
        };
      }
    }

    // Gate 4: Key combo validation (mandatory deny for Meta/Win/Super/OS/Cmd)
    if (req.action === "press_key") {
      const keyCheck = validateKeyCombo(req.key ?? "");
      if (!keyCheck.ok) {
        return {
          ok: false,
          action: req.action,
          errorCode: keyCheck.errorCode,
          error: keyCheck.error,
          riskTier: "handoff",
          requiresHandoff: true,
        };
      }
    }

    // Gate 5: Audio feature gate
    if (
      (req.action === "start_audio_recording" || req.action === "stop_audio_recording") &&
      !this.settings.audioEnabled
    ) {
      return {
        ok: false,
        action: req.action,
        errorCode: COMPUTER_ERROR_CODES.UNSUPPORTED,
        error: "Audio recording is disabled in Computer Use settings",
      };
    }

    // Gate 6: Target app / lock screen / blocked app check
    const targetApp = observing ? observationTarget(req).app : req.window?.app ?? req.app ?? "";
    const targetTitle = req.window?.title;
    if (!isReadOnlyDiscovery && targetApp) {
      if (isLockScreenWindow(targetApp, targetTitle)) {
        return {
          ok: false,
          action: req.action,
          errorCode: COMPUTER_ERROR_CODES.LOCKED,
          error: "Screen is locked; please unlock your session to continue",
          riskTier: "handoff",
          requiresHandoff: true,
        };
      }
      if (isBlockedAppOrWindow(targetApp, targetTitle)) {
        return {
          ok: false,
          action: req.action,
          errorCode: COMPUTER_ERROR_CODES.BLOCKED_APP,
          error: `Automated control of "${targetApp}" is blocked for security`,
          riskTier: "handoff",
          requiresHandoff: true,
        };
      }
    }

    // Discovery and refresh produce observations. Only consumers can require a prior one.
    const targetWinId = req.window?.id ?? req.id;
    if (
      !observing &&
      typeof targetWinId === "number" &&
      (req.screenshotId !== undefined || req.element_index !== undefined)
    ) {
      const obsCheck = this.observationTracker.validateAction(
        targetWinId,
        req.screenshotId,
        req.element_index,
      );
      if (!obsCheck.ok) {
        return {
          ok: false,
          action: req.action,
          errorCode: obsCheck.errorCode,
          error: obsCheck.error,
        };
      }
    }

    // Lock before the first await. Stop must own requests even while approval or the HUD is pending.
    const riskTier = classifyComputerActionRisk(req, targetApp);
    if (riskTier === "handoff") {
      return {
        ok: false,
        action: req.action,
        errorCode: COMPUTER_ERROR_CODES.DENIED,
        error: "This action requires manual handoff to the user",
        riskTier,
        requiresHandoff: true,
      };
    }
    const abortCtrl = new AbortController();
    const { signal } = abortCtrl;
    this.busy = true;
    this.activeAbortController = abortCtrl;
    this.activeSessionId = req.sessionId;
    const needsApproval = riskTier === "always_confirm" || riskTier === "pre_approvable";
    const phase = observing ? "observing" : "operating";
    try {
      if (needsAccess) {
        this.active = true;
        this.registerEscapeHotkey();
        const x = observing ? undefined : req.x ?? req.to_x;
        const y = observing ? undefined : req.y ?? req.to_y;
        this.updateOverlay({
          active: true,
          phase: needsApproval ? "waiting" : phase,
          action: req.action,
          sessionId: req.sessionId,
          appId: targetApp || undefined,
          appName: targetApp || undefined,
          cursor: { isActive: x !== undefined && y !== undefined, x: x ?? 0, y: y ?? 0 },
        });
      }
      this.emitStateChanged();
      signal.throwIfAborted();
      if (needsApproval) {
        const decision = await this.requestApproval({
          signal,
          sessionId: req.sessionId,
          appId: targetApp || "desktop",
          ...(targetTitle ? { appDisplayName: `${targetApp || "Desktop"} (${targetTitle})` } : {}),
          action: req.action,
          riskTier,
          reason: `Allow Zenshi to perform "${req.action}" on ${targetApp || "your desktop"}?`,
        });
        signal.throwIfAborted();
        if (decision === "deny") {
          return {
            ok: false,
            action: req.action,
            errorCode: COMPUTER_ERROR_CODES.DENIED,
            error: "Action was denied by the user",
            riskTier,
          };
        }
        this.updateOverlay({ phase });
        this.emitStateChanged();
      }
      if (needsAccess) {
        await this.inputDrained;
        signal.throwIfAborted();
        const ready = await this.waitForOverlay();
        signal.throwIfAborted();
        if (!ready || !this.settings.enabled || this.getPermissionState() !== "granted") {
          this.stop(req.sessionId);
          return {
            ok: false,
            action: req.action,
            errorCode: COMPUTER_ERROR_CODES.DENIED,
            error: ready ? "Computer Use access was revoked" : "Computer Use stop control is unavailable",
            riskTier,
          };
        }
      }
      // Some OS capture APIs cannot be interrupted. Release the caller immediately and
      // ignore late results while the native operation drains in the background.
      const result = await new Promise<ComputerActionResult>((resolve, reject) => {
        const cancel = () => reject(signal.reason);
        signal.addEventListener("abort", cancel, { once: true });
        void this.dispatchBackendAction(req, signal).then(resolve, reject).finally(() => {
          signal.removeEventListener("abort", cancel);
        });
      });
      signal.throwIfAborted();
      if (result.ok && MUTATING_ACTIONS.has(req.action)) {
        // Observe -> Act -> Refresh rule: invalidate stale observation state
        this.observationTracker.invalidate(targetWinId);
      }
      return { ...result, riskTier };
    } catch (err) {
      if (abortCtrl.signal.aborted) {
        return {
          ok: false,
          action: req.action,
          errorCode: COMPUTER_ERROR_CODES.DENIED,
          error: "Computer Use action was cancelled",
          riskTier,
        };
      }
      return {
        ok: false,
        action: req.action,
        error: err instanceof Error ? err.message : String(err),
        riskTier,
      };
    } finally {
      // A late completion must not unlock or update another turn's controller.
      if (this.activeAbortController === abortCtrl) {
        this.busy = false;
        this.activeAbortController = null;
        if (this.active && !managed && !this.audioRecording) {
          this.closeActivity(undefined, "ended");
        } else {
          if (this.active) this.updateOverlay({ phase: "thinking" });
          this.emitStateChanged();
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Cross-Platform Backend Dispatch
  // -------------------------------------------------------------------------

  private async dispatchBackendAction(
    req: ComputerActionRequest,
    signal: AbortSignal,
  ): Promise<ComputerActionResult> {
    switch (req.action) {
      case "list_windows":
      case "list_apps": {
        const query = observationTarget(req).app.toLowerCase();
        const all = await this.backendListWindows(signal);
        const windows = query ? all.filter((win) => win.app.toLowerCase().includes(query)) : all;
        if (req.action === "list_windows") return { ok: true, action: req.action, data: windows };
        const byApp = new Map<string, ComputerWindow[]>();
        for (const win of windows) {
          const key = win.app || "unknown";
          const bucket = byApp.get(key) ?? [];
          bucket.push(win);
          byApp.set(key, bucket);
        }
        const apps: ComputerAppEntry[] = [...byApp.entries()].map(([appId, appWindows]) => ({
          id: appId,
          displayName: appId,
          isRunning: true,
          windows: appWindows,
        }));
        return { ok: true, action: req.action, data: apps };
      }

      case "get_window": {
        const windows = await this.backendListWindows(signal);
        const { id, app } = observationTarget(req);
        const found = windows.find((w) => id ? w.id === id : app && w.app.toLowerCase().includes(app.toLowerCase()));
        if (!found) {
          return {
            ok: false,
            action: req.action,
            error: "No matching window found",
          };
        }
        return { ok: true, action: req.action, data: found };
      }

      case "launch_app": {
        const appTarget = (req.app ?? "").trim();
        if (!appTarget) {
          return { ok: false, action: req.action, error: "Parameter 'app' is required" };
        }
        const child = spawn(appTarget, [], {
          detached: true,
          stdio: "ignore",
          windowsHide: false,
        });
        child.unref();
        return { ok: true, action: req.action, data: { launched: appTarget } };
      }

      case "activate_window": {
        const winId = req.window?.id ?? req.id;
        const appName = req.window?.app ?? req.app ?? "";
        await this.backendActivateWindow(winId, appName, signal);
        return { ok: true, action: req.action, data: { activated: winId ?? appName } };
      }

      case "get_window_state": {
        const { id, app } = observationTarget(req);
        let targetWin: ComputerWindow = { app: "desktop", id: 0 };
        const desktop = !id && (app.toLowerCase() === "desktop" || (!app && !req.window && req.id === undefined));
        if (!desktop) {
          // Resolve after approval, using live window identity rather than a model-supplied title.
          const windows = await this.backendListWindows(signal);
          signal.throwIfAborted();
          const candidates = windows.filter((win) => win.id > 0 && (id ? win.id === id : !!app) &&
            (!app || win.app.toLowerCase() === app.toLowerCase()));
          const matches = candidates.length > 1 && req.window?.title
            ? candidates.filter((win) => win.title === req.window?.title) : candidates;
          if (matches.length !== 1 || !matches[0]) {
            return { ok: false, action: req.action, error: candidates.length
              ? "Multiple matching windows. Pass a window handle from list_windows."
              : "No matching window found. Refresh with list_windows." };
          }
          const found = matches[0];
          targetWin = found;
          const extension = this.platform === "win32" ? ".exe" : this.platform === "darwin" ? ".app" : "";
          const identity = `${found.app}${extension}`;
          const locked = isLockScreenWindow(identity, found.title);
          if (locked || isBlockedAppOrWindow(identity, found.title)) {
            return { ok: false, action: req.action, requiresHandoff: true, riskTier: "handoff",
              errorCode: locked ? COMPUTER_ERROR_CODES.LOCKED : COMPUTER_ERROR_CODES.BLOCKED_APP,
              error: locked ? "Screen is locked" : "Observation is blocked for this window." };
          }
        }
        const includeScreenshot = req.include_screenshot !== false;
        const includeText = req.include_text !== false;

        const screenshots: ComputerScreenshot[] = includeScreenshot
          ? await this.backendCaptureScreenshots(targetWin)
          : [];
        signal.throwIfAborted();
        const accessibility: ComputerAccessibilityState | null = includeText
          ? await this.backendReadAccessibility(targetWin, signal)
          : null;

        signal.throwIfAborted();
        const primaryScreenshot = screenshots[0];
        if (primaryScreenshot || accessibility?.tree) {
          const elementCount = accessibility?.tree.split("\n").filter((l) => l.trim().length > 0).length ?? 0;
          this.observationTracker.recordObservation(targetWin.id, primaryScreenshot?.id, elementCount);
        } else {
          this.observationTracker.invalidate(targetWin.id);
        }

        const state: ComputerWindowState = {
          window: targetWin,
          accessibility,
          screenshots,
        };
        return {
          ok: true,
          action: req.action,
          data: state,
          ...(primaryScreenshot ? { screenshotUrl: primaryScreenshot.url } : {}),
        };
      }

      case "click": {
        const x = Math.round(req.x ?? 0);
        const y = Math.round(req.y ?? 0);
        const button = normalizeMouseButton(req.mouse_button);
        const count = Math.max(1, Math.min(3, Math.round(req.click_count ?? 1)));
        await this.backendClick(x, y, button, count, signal);
        return { ok: true, action: req.action, data: { x, y, button, count } };
      }

      case "scroll": {
        const x = typeof req.x === "number" ? Math.round(req.x) : undefined;
        const y = typeof req.y === "number" ? Math.round(req.y) : undefined;
        const scrollX = Math.round(req.scrollX ?? 0);
        const scrollY = Math.round(req.scrollY ?? 0);
        await this.backendScroll(x, y, scrollX, scrollY, signal);
        return { ok: true, action: req.action, data: { scrollX, scrollY } };
      }

      case "drag": {
        const fx = Math.round(req.from_x ?? 0);
        const fy = Math.round(req.from_y ?? 0);
        const tx = Math.round(req.to_x ?? 0);
        const ty = Math.round(req.to_y ?? 0);
        await this.backendDrag(fx, fy, tx, ty, signal);
        return { ok: true, action: req.action, data: { from_x: fx, from_y: fy, to_x: tx, to_y: ty } };
      }

      case "type_text": {
        const text = req.text ?? "";
        if (!text) {
          return { ok: false, action: req.action, error: "Parameter 'text' is required" };
        }
        return this.backendTypeText(req, text, signal);
      }

      case "press_key": {
        const check = validateKeyCombo(req.key ?? "");
        if (!check.ok) {
          return {
            ok: false,
            action: req.action,
            errorCode: check.errorCode,
            error: check.error,
          };
        }
        await this.backendPressKey(check.tokens, signal);
        return { ok: true, action: req.action, data: { key: check.normalized } };
      }

      case "set_value": {
        const winId = req.window?.id ?? req.id;
        const elementIndex = req.element_index;
        const value = req.value ?? req.text ?? "";
        if (typeof winId !== "number" || typeof elementIndex !== "number") {
          return {
            ok: false,
            action: req.action,
            error: "Parameters 'window.id' and 'element_index' are required",
          };
        }
        await this.backendSetValue(winId, elementIndex, value, signal);
        return { ok: true, action: req.action, data: { element_index: elementIndex } };
      }

      case "perform_secondary_action": {
        const winId = req.window?.id ?? req.id;
        const elementIndex = req.element_index;
        const secondaryAction = req.secondary_action ?? "invoke";
        if (typeof winId !== "number" || typeof elementIndex !== "number") {
          return {
            ok: false,
            action: req.action,
            error: "Parameters 'window.id' and 'element_index' are required",
          };
        }
        await this.backendSecondaryAction(winId, elementIndex, secondaryAction, signal);
        return {
          ok: true,
          action: req.action,
          data: { element_index: elementIndex, secondary_action: secondaryAction },
        };
      }

      case "start_audio_recording": {
        if (this.audioRecording) {
          return { ok: false, action: req.action, error: "Audio recording is already active" };
        }
        const maxDurationMs = Math.max(
          1_000,
          Math.min(300_000, Math.round(req.max_duration_ms ?? 60_000)),
        );
        this.audioRecording = true;
        this.stopAudioTimer();
        this.audioTimer = setTimeout(() => {
          this.audioRecording = false;
          this.audioTimer = null;
          if (!this.activeSessionId && !this.busy) this.closeActivity(undefined, "ended");
          else this.emitStateChanged();
        }, maxDurationMs);
        if (typeof this.audioTimer.unref === "function") {
          this.audioTimer.unref();
        }
        return {
          ok: true,
          action: req.action,
          data: { recording: true, maxDurationMs },
        };
      }

      case "stop_audio_recording": {
        this.stopAudioTimer();
        const wasRecording = this.audioRecording;
        this.audioRecording = false;
        return {
          ok: true,
          action: req.action,
          data: { recording: false, stopped: wasRecording },
        };
      }

      default:
        return {
          ok: false,
          action: req.action,
          errorCode: COMPUTER_ERROR_CODES.UNSUPPORTED,
          error: `Unsupported Computer Use action "${String(req.action)}"`,
        };
    }
  }

  // -------------------------------------------------------------------------
  // Platform Implementations
  // -------------------------------------------------------------------------

  private async backendListWindows(signal: AbortSignal, nativeOnly = false): Promise<ComputerWindow[]> {
    try {
      if (this.platform === "win32") {
        const stdout = await runPowerShell(WIN32_ENUM_WINDOWS_PS, {}, 8_000, signal);
        const trimmed = stdout.trim();
        if (trimmed) {
          const parsed = JSON.parse(trimmed) as unknown;
          const arr = Array.isArray(parsed) ? parsed : [parsed];
          const results: ComputerWindow[] = [];
          for (const item of arr) {
            if (!item || typeof item !== "object") continue;
            const rec = item as Record<string, unknown>;
            const id = typeof rec["Id"] === "number" ? rec["Id"] : Number(rec["Id"]);
            const app = typeof rec["App"] === "string" ? rec["App"] : "unknown";
            const title = typeof rec["Title"] === "string" ? rec["Title"] : undefined;
            if (!Number.isSafeInteger(id) || id <= 0) continue;
            results.push({ app, id, ...(title ? { title } : {}) });
          }
          if (results.length > 0) return results;
        }
      } else if (this.platform === "darwin") {
        const out = await execFileText("osascript", ["-l", "JavaScript", "-e", DARWIN_LIST_WINDOWS], {
          timeoutMs: 8_000, signal,
        });
        const windows = JSON.parse(out) as ComputerWindow[];
        if (Array.isArray(windows) && windows.length) return windows;
      } else {
        const out = await execFileText("wmctrl", ["-l", "-p", "-x"], { timeoutMs: 8_000, signal });
        const windows = parseX11Windows(out);
        if (windows.length) return windows;
      }
    } catch {
      // Fall through to Electron desktopCapturer window list
    }

    signal.throwIfAborted();
    // A display name or synthetic capture index cannot identify an input target.
    if (nativeOnly) return [];
    const dc = getElectronRuntime()?.desktopCapturer;
    if (!dc) return [];
    try {
      const sources = await dc.getSources({
        types: ["window"],
        thumbnailSize: { width: 1, height: 1 },
      });
      return sources.map((src, idx) => {
        const numericId = Number.parseInt(src.id.split(":")[1] ?? "", 10);
        return {
          app: src.name.split(" - ").pop()?.trim() || "window",
          id: Number.isFinite(numericId) ? numericId : idx + 1,
          title: src.name,
        };
      });
    } catch {
      return [];
    }
  }

  private async backendActivateWindow(
    winId: number | undefined,
    appName: string,
    signal: AbortSignal,
  ): Promise<void> {
    if (this.platform === "win32") {
      if (typeof winId === "number" && winId > 0) {
        await runPowerShell(
          WIN32_ACTIVATE_WINDOW_PS,
          { ZENSHI_CU_HWND: String(winId) },
          8_000,
          signal,
        );
      }
      return;
    }
    if (this.platform === "darwin") {
      if (appName) {
        await execFileText(
          "osascript",
          ["-e", "on run argv", "-e", 'tell application (item 1 of argv) to activate', "-e", "end run", appName],
          { timeoutMs: 8_000, signal },
        );
      }
      return;
    }
    if (typeof winId === "number" && winId > 0) {
      await execFileText("wmctrl", ["-i", "-a", `0x${winId.toString(16)}`], {
        timeoutMs: 8_000,
        signal,
      });
    }
  }

  private async backendCaptureScreenshots(targetWin: ComputerWindow): Promise<ComputerScreenshot[]> {
    const dc = getElectronRuntime()?.desktopCapturer;
    if (!dc) return [];
    try {
      const sources = await dc.getSources({
        types: targetWin.id ? ["window"] : ["screen"],
        thumbnailSize: { width: 1280, height: 800 },
      });
      // A vanished window must not fall back to a different app or the entire desktop.
      const matched = sources.find((source) => targetWin.id
        ? source.id.startsWith(`window:${targetWin.id}:`)
        : source.id.startsWith("screen:"));
      if (!matched || matched.thumbnail.isEmpty()) return [];
      const size = matched.thumbnail.getSize();
      const screenshotId = `cu_shot_${crypto.randomBytes(6).toString("hex")}`;
      return [
        {
          id: screenshotId,
          url: matched.thumbnail.toDataURL(),
          zIndex: 0,
          width: size.width,
          height: size.height,
          originX: 0,
          originY: 0,
        },
      ];
    } catch {
      return [];
    }
  }

  private async backendReadAccessibility(
    targetWin: ComputerWindow,
    signal: AbortSignal,
  ): Promise<ComputerAccessibilityState | null> {
    try {
      if (this.platform === "win32" && targetWin.id > 0) {
        const stdout = await runPowerShell(
          WIN32_UIA_TREE_PS,
          { ZENSHI_CU_HWND: String(targetWin.id) },
          10_000,
          signal,
        );
        const trimmed = stdout.trim();
        if (trimmed) {
          const parsed = JSON.parse(trimmed) as {
            readonly tree?: string;
            readonly focused_element?: string;
          };
          return {
            tree: parsed.tree ?? "",
            ...(parsed.focused_element ? { focused_element: parsed.focused_element } : {}),
          };
        }
      } else if (this.platform === "darwin" && targetWin.app) {
        const out = await execFileText(
          "osascript",
          [
            "-e",
            "on run argv",
            "-e",
            'tell application "System Events" to tell process (item 1 of argv) to get entire contents of front window',
            "-e",
            "end run",
            targetWin.app,
          ],
          { timeoutMs: 8_000, signal },
        );
        return { tree: out.slice(0, 8000) };
      }
    } catch {
      // Accessibility tree reading is best-effort
    }
    return { tree: "" };
  }

  private async trackHeldInput(
    operation: Promise<unknown>,
    release: () => Promise<unknown>,
  ): Promise<void> {
    const completed = operation.catch(async (error: unknown) => {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
        try {
          await release();
        } catch (cause) {
          throw new Error("Could not confirm release of interrupted desktop input.", { cause });
        }
      }
      throw error;
    });
    // Stop hides the HUD immediately. A new owner must wait for prior native cleanup.
    this.inputDrained = completed.then(() => undefined, () => undefined);
    await completed;
  }

  private async backendClick(
    x: number,
    y: number,
    button: "left" | "right" | "middle",
    count: number,
    signal: AbortSignal,
  ): Promise<void> {
    if (this.platform === "win32") {
      const up = button === "right" ? 16 : button === "middle" ? 64 : 4;
      await this.trackHeldInput(
        runPowerShell(WIN32_MOUSE_CLICK_PS, {
          ZENSHI_CU_X: String(x),
          ZENSHI_CU_Y: String(y),
          ZENSHI_CU_BTN: button,
          ZENSHI_CU_COUNT: String(count),
        }, 8_000, signal),
        () => runPowerShell(WIN32_RELEASE_INPUT_PS, { ZENSHI_CU_BUTTON_UP: String(up) }, 4_000),
      );
      return;
    }
    if (this.platform === "darwin") {
      await execFileText(
        "osascript",
        [
          "-e",
          "on run argv",
          "-e",
          'tell application "System Events" to click at {item 1 of argv as integer, item 2 of argv as integer}',
          "-e",
          "end run",
          String(x),
          String(y),
        ],
        { timeoutMs: 8_000, signal },
      );
      return;
    }
    const xBtn = button === "right" ? "3" : button === "middle" ? "2" : "1";
    await this.trackHeldInput(
      execFileText("xdotool", ["mousemove", String(x), String(y), "click", "--repeat", String(count), xBtn],
        { timeoutMs: 8_000, signal }),
      () => execFileText("xdotool", ["mouseup", xBtn], { timeoutMs: 2_000 }),
    );
  }

  private async backendScroll(
    x: number | undefined,
    y: number | undefined,
    scrollX: number,
    scrollY: number,
    signal: AbortSignal,
  ): Promise<void> {
    if (this.platform === "win32") {
      await runPowerShell(
        WIN32_MOUSE_SCROLL_PS,
        {
          ZENSHI_CU_X: x !== undefined ? String(x) : "",
          ZENSHI_CU_Y: y !== undefined ? String(y) : "",
          ZENSHI_CU_SX: String(scrollX),
          ZENSHI_CU_SY: String(scrollY),
        },
        8_000,
        signal,
      );
      return;
    }
    if (this.platform === "linux") {
      const btn = scrollY >= 0 ? "4" : "5";
      const repeats = String(Math.max(1, Math.min(10, Math.abs(Math.round(scrollY / 120)) || 1)));
      const args = x !== undefined && y !== undefined ? ["mousemove", String(x), String(y)] : [];
      await execFileText("xdotool", [...args, "click", "--repeat", repeats, btn], {
        timeoutMs: 8_000,
        signal,
      });
    }
  }

  private async backendDrag(
    fx: number,
    fy: number,
    tx: number,
    ty: number,
    signal: AbortSignal,
  ): Promise<void> {
    if (this.platform === "win32") {
      await this.trackHeldInput(
        runPowerShell(WIN32_MOUSE_DRAG_PS, {
          ZENSHI_CU_FX: String(fx),
          ZENSHI_CU_FY: String(fy),
          ZENSHI_CU_TX: String(tx),
          ZENSHI_CU_TY: String(ty),
        }, 10_000, signal),
        () => runPowerShell(WIN32_RELEASE_INPUT_PS, { ZENSHI_CU_BUTTON_UP: "4" }, 4_000),
      );
      return;
    }
    if (this.platform === "linux") {
      await this.trackHeldInput(
        execFileText("xdotool",
          ["mousemove", String(fx), String(fy), "mousedown", "1", "mousemove", String(tx), String(ty), "mouseup", "1"],
          { timeoutMs: 10_000, signal }),
        () => execFileText("xdotool", ["mouseup", "1"], { timeoutMs: 2_000 }),
      );
    }
  }

  private async backendTypeText(
    req: ComputerActionRequest,
    text: string,
    signal: AbortSignal,
  ): Promise<ComputerActionResult> {
    const stale = {
      ok: false, action: req.action, errorCode: COMPUTER_ERROR_CODES.STALE_STATE,
      error: "Confirm the target window and editable focus with get_window_state before typing.",
    };
    const unsupported = {
      ok: false, action: req.action, errorCode: COMPUTER_ERROR_CODES.UNSUPPORTED, requiresHandoff: true,
      error: "Literal input is unavailable for this field or text. Ask the user to enter it manually.",
    };
    const id = req.window?.id ?? req.id;
    const app = req.window?.app ?? req.app;
    if (typeof app !== "string" || !app.trim() || !id || !Number.isSafeInteger(id) || id < 0) return stale;
    if (!validComputerText(text) || /[\x01-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(text)) return unsupported;
    if (req.element_index !== undefined && this.platform !== "win32") return unsupported;

    signal.throwIfAborted();
    const target = (await this.backendListWindows(signal, true)).find((win) => win.id === id);
    signal.throwIfAborted();
    if (!target || target.app.toLowerCase() !== app.toLowerCase() ||
        (req.window?.title && target.title !== req.window.title)) return stale;
    const extension = this.platform === "win32" ? ".exe" : this.platform === "darwin" ? ".app" : "";
    const identity = `${target.app}${extension}`;
    const locked = isLockScreenWindow(identity, target.title);
    if (locked || isBlockedAppOrWindow(identity, target.title)) {
      return {
        ...unsupported, errorCode: locked ? COMPUTER_ERROR_CODES.LOCKED : COMPUTER_ERROR_CODES.BLOCKED_APP,
        error: "Text input is blocked for this window.",
      };
    }
    if (this.getPermissionState() !== "granted") {
      return { ...unsupported, errorCode: COMPUTER_ERROR_CODES.DENIED, error: "Computer Use permission was revoked." };
    }

    const env = {
      ZENSHI_CU_HWND: String(id), ZENSHI_CU_APP: target.app, ZENSHI_CU_TEXT: text,
      ZENSHI_CU_IDX: req.element_index === undefined ? "" : String(req.element_index),
    };
    // A timeout or cancellation can follow a completed insertion. Consume the
    // observation before dispatch and never try a second method on uncertainty.
    this.observationTracker.invalidate(id);
    let result: string;
    try {
      if (this.platform === "win32") {
        result = await runPowerShell(WIN32_TYPE_TEXT_PS, env, 10_000, signal);
      } else if (this.platform === "darwin") {
        result = await execFileText("osascript", ["-l", "JavaScript", "-e", DARWIN_TYPE_TEXT], {
          env, timeoutMs: 10_000, signal,
        });
      } else {
        result = await execFileText("python3", ["-I", "-c", LINUX_TYPE_TEXT], { env, timeoutMs: 10_000, signal });
      }
    } catch (error) {
      signal.throwIfAborted();
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT" || code === "E2BIG") return unsupported;
      result = "unknown";
    }
    signal.throwIfAborted();
    switch (result.trim()) {
      case "ok": return { ok: true, action: req.action, data: { length: text.length } };
      case "focus": return stale;
      case "unsupported": return unsupported;
      default: return {
        ok: false, action: req.action, requiresHandoff: true,
        error: "Text input may be incomplete. Inspect the field before deciding whether to retry.",
      };
    }
  }

  private async backendPressKey(tokens: readonly string[], signal: AbortSignal): Promise<void> {
    if (this.platform === "win32") {
      const vks = tokens.map((t) => resolveWin32VirtualKey(t));
      if (vks.some((vk) => vk === null)) {
        throw new Error(`Unsupported key token in "${tokens.join("+")}" on Win32`);
      }
      await this.trackHeldInput(
        runPowerShell(WIN32_KEY_COMBO_PS, { ZENSHI_CU_VKS: vks.join(",") }, 8_000, signal),
        () => runPowerShell(WIN32_RELEASE_INPUT_PS, { ZENSHI_CU_KEYS_UP: [...vks].reverse().join(",") }, 4_000),
      );
      return;
    }
    if (this.platform === "darwin") {
      const key = tokens[tokens.length - 1] ?? "";
      const mods: string[] = [];
      for (const mod of tokens.slice(0, -1)) {
        if (mod === "Control") mods.push("control down");
        else if (mod === "Alt") mods.push("option down");
        else if (mod === "Shift") mods.push("shift down");
      }
      const modClause = mods.length > 0 ? ` using {${mods.join(", ")}}` : "";
      await execFileText(
        "osascript",
        [
          "-e",
          "on run argv",
          "-e",
          `tell application "System Events" to keystroke (item 1 of argv)${modClause}`,
          "-e",
          "end run",
          key,
        ],
        { timeoutMs: 8_000, signal },
      );
      return;
    }
    await this.trackHeldInput(
      execFileText("xdotool", ["key", "--clearmodifiers", tokens.join("+")], { timeoutMs: 8_000, signal }),
      () => execFileText("xdotool", ["keyup", tokens.join("+")], { timeoutMs: 2_000 }),
    );
  }

  private async backendSetValue(
    winId: number,
    elementIndex: number,
    value: string,
    signal: AbortSignal,
  ): Promise<void> {
    if (this.platform === "win32") {
      signal.throwIfAborted();
      if (!validComputerText(value) || !Number.isSafeInteger(winId) || winId <= 0 ||
          !Number.isSafeInteger(elementIndex) || elementIndex < 0) {
        throw new Error("Invalid value or target for set_value");
      }
      this.observationTracker.invalidate(winId);
      let status: string;
      try {
        status = await runPowerShell(
          WIN32_SET_VALUE_PS,
          {
            ZENSHI_CU_HWND: String(winId),
            ZENSHI_CU_IDX: String(elementIndex),
            ZENSHI_CU_VALUE: value,
          },
          10_000,
          signal,
        );
      } catch {
        signal.throwIfAborted();
        throw new Error("Could not confirm the value change. Inspect the field before deciding whether to retry.");
      }
      signal.throwIfAborted();
      if (status.trim() !== "ok") throw new Error("The target does not support setting this value");
      return;
    }
    throw new Error(`set_value is not supported natively on ${this.platform}`);
  }

  private async backendSecondaryAction(
    winId: number,
    elementIndex: number,
    secondaryAction: string,
    signal: AbortSignal,
  ): Promise<void> {
    if (this.platform === "win32") {
      await runPowerShell(
        WIN32_SECONDARY_ACTION_PS,
        {
          ZENSHI_CU_HWND: String(winId),
          ZENSHI_CU_IDX: String(elementIndex),
          ZENSHI_CU_ACT: secondaryAction,
        },
        10_000,
        signal,
      );
      return;
    }
    throw new Error(`perform_secondary_action is not supported natively on ${this.platform}`);
  }
}
