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
import type { BrowserWindow as ElectronBrowserWindow } from "electron";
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
  readonly BrowserWindow?: new (options: Electron.BrowserWindowConstructorOptions) => ElectronBrowserWindow;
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
  readonly screen?: {
    getPrimaryDisplay(): {
      readonly workArea: { x: number; y: number; width: number; height: number };
      readonly bounds: { x: number; y: number; width: number; height: number };
    };
  };
  readonly systemPreferences?: {
    getMediaAccessStatus?(mediaType: string): string;
    isTrustedAccessibilityClient?(prompt: boolean): boolean;
  };
  readonly app?: {
    isReady?(): boolean;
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
// Overlay HTML Builder
// ---------------------------------------------------------------------------

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildOverlayHtml(state: ComputerOverlayState): string {
  const accent = /^#[0-9a-fA-F]{6}$/.test(state.accentColor) ? state.accentColor : "#3a83f7";
  const usingText = escapeHtml(state.usingLabel);
  const escText = escapeHtml(state.escLabel);
  const actionSuffix = state.actionLabel ? ` · ${escapeHtml(state.actionLabel)}` : "";
  const showPill = state.active && !state.pipHidden;
  const cursorVisible = state.active && state.cursor.isActive;
  const cx = Math.round(state.cursor.x);
  const cy = Math.round(state.cursor.y);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  html, body {
    margin: 0;
    padding: 0;
    width: 100vw;
    height: 100vh;
    overflow: hidden;
    background: transparent;
    pointer-events: none;
    user-select: none;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif;
  }
  .frame {
    position: fixed;
    inset: 0;
    box-sizing: border-box;
    border: 3px solid ${state.active ? accent : "transparent"};
    box-shadow: ${state.active ? `inset 0 0 24px ${accent}55` : "none"};
    transition: border-color 140ms ease;
  }
  .pill {
    position: fixed;
    top: 14px;
    right: 16px;
    display: ${showPill ? "inline-flex" : "none"};
    align-items: center;
    gap: 8px;
    padding: 6px 12px;
    border-radius: 999px;
    background: rgba(18, 19, 22, 0.88);
    color: #f2f3f5;
    font-size: 12px;
    line-height: 1.2;
    font-weight: 500;
    border: 1px solid ${accent}88;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
    backdrop-filter: blur(10px);
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 999px;
    background: ${accent};
    box-shadow: 0 0 8px ${accent};
  }
  .esc {
    color: #a1a6b3;
    font-size: 11px;
    padding: 2px 6px;
    border-radius: 5px;
    background: rgba(255, 255, 255, 0.08);
    border: 1px solid rgba(255, 255, 255, 0.12);
  }
  .cursor-ring {
    position: fixed;
    width: 24px;
    height: 24px;
    margin-left: -12px;
    margin-top: -12px;
    left: ${cx}px;
    top: ${cy}px;
    border-radius: 999px;
    border: 2px solid ${accent};
    box-shadow: 0 0 10px ${accent}aa;
    display: ${cursorVisible ? "block" : "none"};
  }
</style>
</head>
<body>
  <div id="frame" class="frame"></div>
  <div id="pill" class="pill">
    <span id="dot" class="dot"></span>
    <span id="label">${usingText}${actionSuffix}</span>
    <span id="esc" class="esc">${escText}</span>
  </div>
  <div id="cursor" class="cursor-ring"></div>
</body>
</html>`;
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

const WIN32_TYPE_TEXT_PS = `
Add-Type -AssemblyName System.Windows.Forms
$text = $env:ZENSHI_CU_TEXT
if ($text) {
  $escaped = [System.Text.RegularExpressions.Regex]::Replace($text, '([+^%~(){}\\[\\]])', '{$1}')
  [System.Windows.Forms.SendKeys]::SendWait($escaped)
}
Write-Output "ok"
`;

const WIN32_SET_VALUE_PS = `
Add-Type -AssemblyName UIAutomationClient -ErrorAction SilentlyContinue
Add-Type -AssemblyName UIAutomationTypes -ErrorAction SilentlyContinue
$hwnd = [IntPtr]::new([Int64]$env:ZENSHI_CU_HWND)
$idx = [int]$env:ZENSHI_CU_IDX
$val = $env:ZENSHI_CU_VALUE
$root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
$els = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
if ($idx -lt 0 -or $idx -ge $els.Count) { throw "Element index out of bounds" }
$el = $els.Item($idx)
$vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
if ($vp -ne $null) { $vp.SetValue($val); Write-Output "ok" } else { throw "Element does not support ValuePattern" }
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
  readonly onOverlayChange?: (overlay: ComputerOverlayState) => void;
  readonly onApprovalRequest?: (event: ComputerApprovalRequestEvent) => void;
  readonly onStateChange?: (snapshot: ComputerRuntimeSnapshot) => void;
}

interface PendingApprovalEntry {
  readonly event: ComputerApprovalRequestEvent;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly resolve: (decision: ComputerApprovalDecision) => void;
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
  private escapeRegistered = false;
  private overlayWindow: ElectronBrowserWindow | null = null;
  private overlayLoaded = false;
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
    this.onOverlayChange = options.onOverlayChange;
    this.onApprovalRequest = options.onApprovalRequest;
    this.onStateChange = options.onStateChange;

    this.settings = loadComputerUseSettings(this.configPath);
    this.overlayState = {
      active: false,
      accentColor: this.settings.accentColor,
      usingLabel: this.settings.strings?.usingComputer ?? "Zenshi is using your computer",
      escLabel: this.settings.strings?.escToCancel ?? "Esc to cancel",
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
    this.overlayState = {
      ...this.overlayState,
      accentColor: this.settings.accentColor,
      usingLabel: this.settings.strings?.usingComputer ?? "Zenshi is using your computer",
      escLabel: this.settings.strings?.escToCancel ?? "Esc to cancel",
      pipHidden: this.settings.alwaysHidePip,
    };
    this.syncOverlayWindow();
    if (!this.settings.enabled && this.active) {
      this.stop();
    }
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
    this.overlayState = { ...this.overlayState, pipHidden: Boolean(hidden) };
    this.syncOverlayWindow();
    this.emitOverlayChanged();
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
      overlay: {
        ...this.overlayState,
        cursor: { ...this.overlayState.cursor },
      },
      pendingApprovals: [...this.pendingApprovals.values()].map((p) => p.event),
    };
  }

  // -------------------------------------------------------------------------
  // Approval Bridge (300s timeout, allow_once / always_allow / deny)
  // -------------------------------------------------------------------------

  async requestApproval(params: {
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
      if (sessionId && entry.event.sessionId && entry.event.sessionId !== sessionId) {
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
    if (this.escapeRegistered) return;
    const gs = getElectronRuntime()?.globalShortcut;
    if (!gs) return;
    try {
      if (gs.register("Escape", () => {
        this.stop();
      })) {
        this.escapeRegistered = true;
      }
    } catch {
      // Ignore hotkey registration errors in headless contexts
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

  private ensureOverlayWindow(): ElectronBrowserWindow | null {
    if (this.disposed) return null;
    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      return this.overlayWindow;
    }
    const electron = getElectronRuntime();
    if (!electron?.BrowserWindow || !electron.screen || electron.app?.isReady?.() === false) {
      return null;
    }
    try {
      const display = electron.screen.getPrimaryDisplay();
      const bounds = display.bounds;
      const win = new electron.BrowserWindow({
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        transparent: true,
        frame: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        focusable: false,
        resizable: false,
        movable: false,
        hasShadow: false,
        show: false,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      win.setIgnoreMouseEvents(true, { forward: true });
      win.setAlwaysOnTop(true, "screen-saver");
      win.on("closed", () => {
        this.overlayWindow = null;
        this.overlayLoaded = false;
      });
      this.overlayWindow = win;
      this.overlayLoaded = false;
      return win;
    } catch {
      return null;
    }
  }

  private syncOverlayWindow(): void {
    if (!this.overlayState.active) {
      if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
        this.overlayWindow.hide();
      }
      return;
    }
    const win = this.ensureOverlayWindow();
    if (!win) return;
    const html = buildOverlayHtml(this.overlayState);
    const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
    if (!this.overlayLoaded) {
      this.overlayLoaded = true;
      void win.loadURL(dataUrl).then(() => {
        if (!win.isDestroyed() && this.overlayState.active) {
          win.showInactive();
        }
      }).catch(() => undefined);
    } else {
      void win.loadURL(dataUrl).then(() => {
        if (!win.isDestroyed() && this.overlayState.active) {
          win.showInactive();
        }
      }).catch(() => undefined);
    }
  }

  private updateOverlay(patch: Partial<ComputerOverlayState>): void {
    this.overlayState = {
      ...this.overlayState,
      ...patch,
      cursor: patch.cursor ?? this.overlayState.cursor,
    };
    this.syncOverlayWindow();
    this.emitOverlayChanged();
  }

  private emitOverlayChanged(): void {
    this.onOverlayChange?.({
      ...this.overlayState,
      cursor: { ...this.overlayState.cursor },
    });
  }

  private emitStateChanged(): void {
    this.onStateChange?.(this.getSnapshot());
  }

  // -------------------------------------------------------------------------
  // Lifecycle: stop / endTurn / dispose
  // -------------------------------------------------------------------------

  stop(sessionId?: string): ComputerRuntimeSnapshot {
    if (sessionId && this.activeSessionId && this.activeSessionId !== sessionId) {
      this.rejectAllPendingApprovals(sessionId);
      return this.getSnapshot();
    }
    if (this.activeAbortController) {
      this.activeAbortController.abort();
      this.activeAbortController = null;
    }
    this.stopAudioTimer();
    this.audioRecording = false;
    this.busy = false;
    this.active = false;
    this.activeSessionId = undefined;
    this.rejectAllPendingApprovals(sessionId);
    this.unregisterEscapeHotkey();
    this.updateOverlay({
      active: false,
      cursor: { isActive: false, x: 0, y: 0 },
    });
    this.emitStateChanged();
    return this.getSnapshot();
  }

  endTurn(sessionId?: string): void {
    if (sessionId) {
      this.sessionAllowedApps.delete(sessionId);
    } else {
      this.sessionAllowedApps.clear();
    }
    this.stop(sessionId);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    this.sessionAllowedApps.clear();
    this.observationTracker.clear();
    if (this.overlayWindow && !this.overlayWindow.isDestroyed()) {
      this.overlayWindow.destroy();
      this.overlayWindow = null;
    }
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

    // Gate 1: Enabled check for non-discovery actions
    if (!isReadOnlyDiscovery && !this.settings.enabled) {
      return {
        ok: false,
        action: req.action,
        errorCode: COMPUTER_ERROR_CODES.DENIED,
        error: "Computer Use is disabled. Enable it in Settings -> Computer Use.",
      };
    }

    // Gate 2: Single-active-request mutex
    if (this.busy) {
      return {
        ok: false,
        action: req.action,
        errorCode: COMPUTER_ERROR_CODES.BUSY,
        error: "Computer Use helper already has an active request",
      };
    }

    // Gate 3: Permission check (darwin Screen Recording + Accessibility)
    if (!isReadOnlyDiscovery) {
      const permission = this.getPermissionState();
      if (permission === "denied") {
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
    const targetApp = req.window?.app ?? req.app ?? "";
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

    // Gate 7: Observation freshness check
    const targetWinId = req.window?.id ?? req.id;
    if (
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

    // Gate 8: Risk classification & approval bridge
    const riskTier = classifyComputerActionRisk(req, targetApp);
    if (!isReadOnlyDiscovery) {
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
      if (riskTier === "always_confirm" || riskTier === "pre_approvable") {
        const decision = await this.requestApproval({
          ...(req.sessionId ? { sessionId: req.sessionId } : {}),
          appId: targetApp || "desktop",
          ...(targetTitle ? { appDisplayName: `${targetApp || "Desktop"} (${targetTitle})` } : {}),
          action: req.action,
          riskTier,
          reason: `Allow Zenshi to perform "${req.action}" on ${targetApp || "your desktop"}?`,
        });
        if (decision === "deny") {
          return {
            ok: false,
            action: req.action,
            errorCode: COMPUTER_ERROR_CODES.DENIED,
            error: "Action was denied by the user",
            riskTier,
          };
        }
      }
    }

    // Acquire mutex and enter active execution state
    this.busy = true;
    const shouldActivateOverlay = !isReadOnlyDiscovery;
    const abortCtrl = new AbortController();
    this.activeAbortController = abortCtrl;
    if (shouldActivateOverlay) {
      this.active = true;
      this.activeSessionId = req.sessionId;
      this.registerEscapeHotkey();
      this.updateOverlay({
        active: true,
        ...(req.sessionId ? { sessionId: req.sessionId } : {}),
        ...(targetApp ? { appId: targetApp, appName: targetApp } : {}),
        actionLabel: req.action.replace(/_/g, " "),
        cursor:
          typeof req.x === "number" && typeof req.y === "number"
            ? { isActive: true, x: req.x, y: req.y }
            : this.overlayState.cursor,
      });
    }
    this.emitStateChanged();

    try {
      const result = await this.dispatchBackendAction(req, abortCtrl.signal);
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
      this.busy = false;
      if (this.activeAbortController === abortCtrl) {
        this.activeAbortController = null;
      }
      this.emitStateChanged();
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
      case "list_windows": {
        const windows = await this.backendListWindows(signal);
        return { ok: true, action: req.action, data: windows };
      }

      case "list_apps": {
        const windows = await this.backendListWindows(signal);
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
        const found = windows.find((w) => {
          if (typeof req.id === "number" && w.id === req.id) return true;
          if (req.app && w.app.toLowerCase().includes(req.app.toLowerCase())) return true;
          return false;
        });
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
        const targetWin: ComputerWindow = req.window ?? {
          app: req.app ?? "desktop",
          id: req.id ?? 0,
        };
        const includeScreenshot = req.include_screenshot !== false;
        const includeText = req.include_text !== false;

        const screenshots: ComputerScreenshot[] = includeScreenshot
          ? await this.backendCaptureScreenshots(targetWin)
          : [];
        const accessibility: ComputerAccessibilityState | null = includeText
          ? await this.backendReadAccessibility(targetWin, signal)
          : null;

        const primaryScreenshot = screenshots[0];
        if (primaryScreenshot) {
          const elementCount = accessibility?.tree
            ? accessibility.tree.split("\n").filter((l) => l.trim().length > 0).length
            : 0;
          this.observationTracker.recordObservation(targetWin.id, primaryScreenshot.id, elementCount);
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
        this.updateOverlay({ cursor: { isActive: true, x, y } });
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
        this.updateOverlay({ cursor: { isActive: true, x: tx, y: ty } });
        return { ok: true, action: req.action, data: { from_x: fx, from_y: fy, to_x: tx, to_y: ty } };
      }

      case "type_text": {
        const text = req.text ?? "";
        if (!text) {
          return { ok: false, action: req.action, error: "Parameter 'text' is required" };
        }
        await this.backendTypeText(text, signal);
        return { ok: true, action: req.action, data: { length: text.length } };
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
          this.emitStateChanged();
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

  private async backendListWindows(signal: AbortSignal): Promise<ComputerWindow[]> {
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
            if (!Number.isFinite(id)) continue;
            results.push({ app, id, ...(title ? { title } : {}) });
          }
          if (results.length > 0) return results;
        }
      } else if (this.platform === "darwin") {
        const script =
          'tell application "System Events" to get {name, id} of every window of (every process whose background only is false)';
        const out = await execFileText("osascript", ["-e", script], { timeoutMs: 8_000, signal });
        if (out.trim()) {
          return [{ app: "desktop", id: 1, title: out.trim().slice(0, 200) }];
        }
      } else {
        const out = await execFileText("wmctrl", ["-l", "-p"], { timeoutMs: 8_000, signal });
        const lines = out
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        return lines.map((line, idx) => {
          const parts = line.split(/\s+/);
          const hexId = parts[0] ?? String(idx + 1);
          const id = Number.parseInt(hexId, 16) || idx + 1;
          const title = parts.slice(4).join(" ") || hexId;
          return { app: parts[3] ?? "x11", id, title };
        });
      }
    } catch {
      // Fall through to Electron desktopCapturer window list
    }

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
        types: ["window", "screen"],
        thumbnailSize: { width: 1280, height: 800 },
      });
      const targetTitle = (targetWin.title ?? "").toLowerCase();
      const targetApp = targetWin.app.toLowerCase();
      const matched =
        sources.find((s) => targetTitle && s.name.toLowerCase().includes(targetTitle)) ??
        sources.find((s) => targetApp && s.name.toLowerCase().includes(targetApp)) ??
        sources.find((s) => s.id.startsWith("screen:")) ??
        sources[0];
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

  private async backendClick(
    x: number,
    y: number,
    button: "left" | "right" | "middle",
    count: number,
    signal: AbortSignal,
  ): Promise<void> {
    if (this.platform === "win32") {
      await runPowerShell(
        WIN32_MOUSE_CLICK_PS,
        {
          ZENSHI_CU_X: String(x),
          ZENSHI_CU_Y: String(y),
          ZENSHI_CU_BTN: button,
          ZENSHI_CU_COUNT: String(count),
        },
        8_000,
        signal,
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
    await execFileText(
      "xdotool",
      ["mousemove", String(x), String(y), "click", "--repeat", String(count), xBtn],
      { timeoutMs: 8_000, signal },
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
      await runPowerShell(
        WIN32_MOUSE_DRAG_PS,
        {
          ZENSHI_CU_FX: String(fx),
          ZENSHI_CU_FY: String(fy),
          ZENSHI_CU_TX: String(tx),
          ZENSHI_CU_TY: String(ty),
        },
        10_000,
        signal,
      );
      return;
    }
    if (this.platform === "linux") {
      await execFileText(
        "xdotool",
        ["mousemove", String(fx), String(fy), "mousedown", "1", "mousemove", String(tx), String(ty), "mouseup", "1"],
        { timeoutMs: 10_000, signal },
      );
    }
  }

  private async backendTypeText(text: string, signal: AbortSignal): Promise<void> {
    if (this.platform === "win32") {
      await runPowerShell(WIN32_TYPE_TEXT_PS, { ZENSHI_CU_TEXT: text }, 10_000, signal);
      return;
    }
    if (this.platform === "darwin") {
      await execFileText(
        "osascript",
        ["-e", "on run argv", "-e", 'tell application "System Events" to keystroke (item 1 of argv)', "-e", "end run", text],
        { timeoutMs: 10_000, signal },
      );
      return;
    }
    await execFileText("xdotool", ["type", "--clearmodifiers", "--", text], {
      timeoutMs: 10_000,
      signal,
    });
  }

  private async backendPressKey(tokens: readonly string[], signal: AbortSignal): Promise<void> {
    if (this.platform === "win32") {
      const vks = tokens.map((t) => resolveWin32VirtualKey(t));
      if (vks.some((vk) => vk === null)) {
        throw new Error(`Unsupported key token in "${tokens.join("+")}" on Win32`);
      }
      await runPowerShell(
        WIN32_KEY_COMBO_PS,
        { ZENSHI_CU_VKS: vks.join(",") },
        8_000,
        signal,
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
    await execFileText("xdotool", ["key", "--clearmodifiers", tokens.join("+")], {
      timeoutMs: 8_000,
      signal,
    });
  }

  private async backendSetValue(
    winId: number,
    elementIndex: number,
    value: string,
    signal: AbortSignal,
  ): Promise<void> {
    if (this.platform === "win32") {
      await runPowerShell(
        WIN32_SET_VALUE_PS,
        {
          ZENSHI_CU_HWND: String(winId),
          ZENSHI_CU_IDX: String(elementIndex),
          ZENSHI_CU_VALUE: value,
        },
        10_000,
        signal,
      );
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
