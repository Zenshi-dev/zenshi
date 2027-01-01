import type { ComputerWindow } from "../shared/computer-types.js";

// Strings travel as data in the native helper's environment. A NUL truncates it,
// and an unpaired UTF-16 surrogate would silently become a replacement character.
export function validComputerText(value: string): boolean {
  return typeof value === "string" && !/[\0\uD800-\uDFFF]/u.test(value);
}

// Native edit controls can replace the selection in one undoable operation.
// For other writable UIA controls send a single UTF-16 packet batch. Never
// reinterpret a partial or unconfirmed dispatch as permission to type again.
export const WIN32_TYPE_TEXT_PS = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class ZenshiLiteral {
  [StructLayout(LayoutKind.Sequential)] struct GUI {
    public int size, flags;
    public IntPtr active, focus, capture, menuOwner, moveSize, caret;
    public int left, top, right, bottom;
  }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT {
    public ushort vk, scan;
    public uint flags, time;
    public UIntPtr extra;
  }
  // INPUT's union must have the size and alignment of its largest member on both ABIs.
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT {
    public int x, y;
    public uint data, flags, time;
    public UIntPtr extra;
  }
  [StructLayout(LayoutKind.Explicit)] struct PAYLOAD {
    [FieldOffset(0)] public KEYBDINPUT key;
    [FieldOffset(0)] public MOUSEINPUT mouse;
  }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public PAYLOAD data; }
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GUI info);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] static extern bool IsChild(IntPtr parent, IntPtr child);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool IsWindowUnicode(IntPtr hwnd);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int size);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowLong(IntPtr hwnd, int index);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, IntPtr undo, string text, uint flags, uint timeout, out UIntPtr result);
  [DllImport("user32.dll")] static extern uint SendInput(uint count, INPUT[] inputs, int size);

  public static IntPtr Focus(IntPtr target) {
    GUI info = new GUI(); info.size = Marshal.SizeOf(typeof(GUI));
    if (GetForegroundWindow() != target || !GetGUIThreadInfo(0, ref info) || info.active != target ||
        info.focus == IntPtr.Zero || (target != info.focus && !IsChild(target, info.focus)) ||
        !IsWindowEnabled(info.focus) || info.menuOwner != IntPtr.Zero) return IntPtr.Zero;
    uint pid; GetWindowThreadProcessId(target, out pid);
    string app = System.Diagnostics.Process.GetProcessById((int)pid).ProcessName;
    if (!String.Equals(app, Environment.GetEnvironmentVariable("ZENSHI_CU_APP"), StringComparison.OrdinalIgnoreCase)) return IntPtr.Zero;
    return info.focus;
  }
  public static bool IsEdit(IntPtr hwnd) {
    var name = new StringBuilder(128);
    GetClassName(hwnd, name, name.Capacity);
    switch (name.ToString().ToUpperInvariant()) {
      case "EDIT": case "RICHEDIT20W": case "RICHEDIT50W": case "RICHEDITD2DPT": return true;
      default: return false;
    }
  }
  public static string ReplaceSelection(IntPtr target, IntPtr hwnd, string text) {
    int style = GetWindowLong(hwnd, -16);
    const int ES_READONLY = 0x800, ES_PASSWORD = 0x20, ES_MULTILINE = 4;
    if (style == 0 || !IsWindowUnicode(hwnd) || (style & (ES_READONLY | ES_PASSWORD)) != 0 ||
        ((style & ES_MULTILINE) == 0 && text.IndexOfAny(new char[]{'\r','\n'}) >= 0)) return "unsupported";
    if (Focus(target) != hwnd) return "focus";
    const uint EM_REPLACESEL = 0xC2;
    UIntPtr result;
    return SendMessageTimeout(hwnd, EM_REPLACESEL, new IntPtr(1), text, 0x22, 3000, out result) != IntPtr.Zero ? "ok" : "unknown";
  }
  public static string Unicode(IntPtr target, IntPtr hwnd, string text) {
    const uint INPUT_KEYBOARD = 1, KEYEVENTF_UNICODE = 4, KEYEVENTF_KEYUP = 2;
    var inputs = new INPUT[text.Length * 2];
    for (int i = 0; i < text.Length; ++i) {
      if (Char.IsControl(text[i])) return "unsupported";
      var down = new INPUT { type = INPUT_KEYBOARD };
      down.data.key.scan = text[i]; down.data.key.flags = KEYEVENTF_UNICODE;
      inputs[2*i] = down;
      down.data.key.flags |= KEYEVENTF_KEYUP;
      inputs[2*i+1] = down;
    }
    foreach (int key in new int[]{0x10,0x11,0x12,0x5B,0x5C}) {
      if (GetAsyncKeyState(key) < 0) return "focus";
    }
    if (Focus(target) != hwnd) return "focus";
    return SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))) == inputs.Length ? "ok" : "unknown";
  }
}
'@
$target = [IntPtr]::new([Int64]$env:ZENSHI_CU_HWND)
$focus = [ZenshiLiteral]::Focus($target)
if ($focus -eq [IntPtr]::Zero) { return 'focus' }
$native = [ZenshiLiteral]::IsEdit($focus)
if (!$native -or $env:ZENSHI_CU_IDX) {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  $field = [System.Windows.Automation.AutomationElement]::FocusedElement
  if (!$field -or !$field.Current.HasKeyboardFocus) { return 'focus' }
  if (!$field.Current.IsEnabled -or $field.Current.IsPassword -or $field.Current.IsOffscreen) { return 'unsupported' }
  if ($env:ZENSHI_CU_IDX) {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($target)
    $items = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    $idx = [int]$env:ZENSHI_CU_IDX
    if ($idx -lt 0 -or $idx -ge $items.Count -or ![System.Windows.Automation.Automation]::Compare($field, $items.Item($idx))) { return 'focus' }
  }
  if (!$native) {
    $role = $field.Current.ControlType.ProgrammaticName
    if ($role -notin @('ControlType.Edit', 'ControlType.Document', 'ControlType.ComboBox')) { return 'unsupported' }
    $pattern = $null
    if ($field.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
      if ($pattern.Current.IsReadOnly) { return 'unsupported' }
    } elseif ($field.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$pattern)) {
      $selection = $pattern.GetSelection()
      if ($selection.Length -ne 1 -or $selection[0].GetAttributeValue([System.Windows.Automation.TextPattern]::IsReadOnlyAttribute) -ne $false) { return 'unsupported' }
    } else { return 'unsupported' }
  }
  if (!$field.Current.HasKeyboardFocus) { return 'focus' }
}
if ($native) { return [ZenshiLiteral]::ReplaceSelection($target, $focus, $env:ZENSHI_CU_TEXT) }
return [ZenshiLiteral]::Unicode($target, $focus, $env:ZENSHI_CU_TEXT)
`;

// Use the same Core Graphics window IDs for discovery and the final focus check.
const DARWIN_WINDOWS = `
ObjC.import('Foundation');
ObjC.import('CoreGraphics');
function windows() {
  return ObjC.deepUnwrap($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, $.kCGNullWindowID))
    .filter(w => w.kCGWindowLayer === 0 && w.kCGWindowOwnerName && w.kCGWindowNumber > 0);
}
`;

export const DARWIN_LIST_WINDOWS = DARWIN_WINDOWS + `
JSON.stringify(windows().map(w => ({id: w.kCGWindowNumber, app: w.kCGWindowOwnerName, title: w.kCGWindowName || ''})));
`;

export const DARWIN_TYPE_TEXT = DARWIN_WINDOWS + `
function run() {
  const env = key => ObjC.unwrap($.NSProcessInfo.processInfo.environment.objectForKey($(key)));
  const id = Number(env('ZENSHI_CU_HWND'));
  const app = env('ZENSHI_CU_APP');
  const front = Application('System Events').applicationProcesses.whose({ frontmost: true })[0];
  function focused() {
    const w = windows()[0];
    return w && w.kCGWindowNumber === id && w.kCGWindowOwnerName === app &&
      w.kCGWindowOwnerPID === front.unixId() && front.frontmost();
  }
  if (!focused()) return 'focus';
  const field = front.attributes.byName('AXFocusedUIElement').value();
  if (!field || !field.focused()) return 'focus';
  const selected = field.attributes.byName('AXSelectedText');
  if (!field.enabled() || field.subrole() === 'AXSecureTextField' || !selected.exists() || !selected.settable()) return 'unsupported';
  if (!focused() || !field.focused()) return 'focus';
  selected.value = env('ZENSHI_CU_TEXT');
  return 'ok';
}
`;

// wmctrl -lpx prints id, desktop, pid, WM_CLASS, host, title. The hostname
// alone cannot identify which application was approved for input.
export function parseX11Windows(output: string): ComputerWindow[] {
  const windows: ComputerWindow[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = /^(0x[\da-f]+)\s+-?\d+\s+\d+\s+(\S+)\s+\S+\s*(.*)$/i.exec(line.trim());
    if (!match) continue;
    const id = Number(match[1]);
    const app = match[2]!.replace(/^[^.]*\./, "");
    if (Number.isSafeInteger(id) && id > 0 && app) windows.push({ id, app, title: match[3] ?? "" });
  }
  return windows;
}

// AT-SPI inserts UTF-8 at a character offset. It has no atomic replace-selection
// method, so never delete a selection in preparation for a fallible second call.
export const LINUX_TYPE_TEXT = String.raw`
import os, subprocess, sys

def stop(status):
    print(status)
    sys.exit(0)

try:
    import gi
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi
except (ImportError, ValueError):
    stop('unsupported')

text = os.environ.pop('ZENSHI_CU_TEXT')
window = int(os.environ['ZENSHI_CU_HWND'])
def xdo(*args):
    try:
        return int(subprocess.check_output(['xdotool', *args], timeout=1))
    except (OSError, ValueError, subprocess.SubprocessError):
        stop('unsupported')

if xdo('getactivewindow') != window:
    stop('focus')
pid = xdo('getwindowpid', str(window))
Atspi.init()
S = Atspi.StateType

def children(node):
    for i in range(node.get_child_count()):
        child = node.get_child_at_index(i)
        if child is not None:
            yield child

apps = [app for app in children(Atspi.get_desktop(0)) if app.get_process_id() == pid]
frames = [frame for app in apps for frame in children(app) if frame.get_state_set().contains(S.ACTIVE)]
if len(frames) != 1:
    stop('focus')
stack = frames[:]
for _ in range(2048):
    if not stack:
        stop('focus')
    field = stack.pop()
    states = field.get_state_set()
    if states.contains(S.FOCUSED) and states.contains(S.EDITABLE):
        break
    if field.get_child_count() > 2048:
        stop('unsupported')
    stack.extend(children(field))
else:
    stop('unsupported')
if field.get_role() == Atspi.Role.PASSWORD_TEXT or not states.contains(S.ENABLED):
    stop('unsupported')
if not field.get_editable_text_iface() or not field.get_text_iface() or field.get_n_selections() != 0:
    stop('unsupported')
position = field.get_caret_offset()
if position < 0 or position > field.get_character_count():
    stop('unsupported')
if xdo('getactivewindow') != window or xdo('getwindowpid', str(window)) != pid:
    stop('focus')
field.clear_cache()
states = field.get_state_set()
if not all(states.contains(s) for s in (S.FOCUSED, S.EDITABLE, S.ENABLED)) or field.get_role() == Atspi.Role.PASSWORD_TEXT:
    stop('focus')
if field.get_caret_offset() != position or field.get_n_selections() != 0:
    stop('focus')
print('ok' if field.insert_text(position, text, len(text.encode('utf-8'))) else 'unknown')
`;
