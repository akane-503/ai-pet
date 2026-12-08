'use strict';
// 通过 koffi 调用 user32/dwmapi 枚举可见顶层窗口，用于“吸附到窗口”。加载失败时退化为只吸附屏幕边缘。
let koffi = null;
let api = null;
const { coversMonitor } = require('../shared/geometry');

// 输出缓冲一次分配、反复使用：GetWindowTextW/GetClassNameW/QueryFullProcessImageNameW
// 原来每次调用都新建 JS 字符串数组，32 KiB 的进程路径还会触发 koffi 在调用期间额外分配。
// 系统提交内存吃紧时（本机装 T-053 后出现过）这类分配失败会让 koffi 直接 abort。
// Buffer 由调用方持有，koffi 只借指针，不产生每次调用的临时分配。
const titleBuf = Buffer.alloc(256 * 2);
const classBuf = Buffer.alloc(128 * 2);
const pathBuf = Buffer.alloc(32768 * 2);
const pathSize = [32768];
let enumSink = null;
let enumCallback = null;

function utf16(buf, chars) {
  const n = Math.max(0, Math.min(Number(chars) || 0, buf.length / 2));
  return n ? buf.toString('utf16le', 0, n * 2) : '';
}

function init() {
  if (api !== null) return api;
  try {
    koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    const dwmapi = koffi.load('dwmapi.dll');
    const kernel32 = koffi.load('kernel32.dll');
    const shell32 = koffi.load('shell32.dll');
    const RECT = koffi.struct('RECT', { left: 'long', top: 'long', right: 'long', bottom: 'long' });
    const POINT = koffi.struct('POINT', { x: 'long', y: 'long' });
    const EnumWindowsProc = koffi.proto('bool __stdcall EnumWindowsProc(void *hwnd, intptr lParam)');
    const MONITORINFO = koffi.struct('MONITORINFO', { cbSize: 'uint32', rcMonitor: RECT, rcWork: RECT, dwFlags: 'uint32' });
    const APPBARDATA = koffi.struct('APPBARDATA', { cbSize: 'uint32', hWnd: 'void *', uCallbackMessage: 'uint32', uEdge: 'uint32', rc: RECT, lParam: 'intptr' });
    api = {
      RECT, EnumWindowsProc, MONITORINFO, APPBARDATA,
      MonitorFromWindow: user32.func('void * __stdcall MonitorFromWindow(void *hwnd, uint32 flags)'),
      GetMonitorInfoW: user32.func('bool __stdcall GetMonitorInfoW(void *monitor, _Inout_ MONITORINFO *info)'),
      SHAppBarMessage: shell32.func('uintptr __stdcall SHAppBarMessage(uint32 msg, _Inout_ APPBARDATA *data)'),
      EnumWindows: user32.func('bool __stdcall EnumWindows(EnumWindowsProc *cb, intptr lParam)'),
      IsWindowVisible: user32.func('bool __stdcall IsWindowVisible(void *hwnd)'),
      IsWindow: user32.func('bool __stdcall IsWindow(void *hwnd)'),
      IsIconic: user32.func('bool __stdcall IsIconic(void *hwnd)'),
      IsZoomed: user32.func('bool __stdcall IsZoomed(void *hwnd)'),
      GetWindowTextW: user32.func('int __stdcall GetWindowTextW(void *hwnd, _Out_ char16_t *buf, int n)'),
      GetClassNameW: user32.func('int __stdcall GetClassNameW(void *hwnd, _Out_ char16_t *buf, int n)'),
      GetWindowLongPtrW: user32.func('intptr __stdcall GetWindowLongPtrW(void *hwnd, int idx)'),
      GetForegroundWindow: user32.func('void * __stdcall GetForegroundWindow()'),
      GetWindowThreadProcessId: user32.func('uint32 __stdcall GetWindowThreadProcessId(void *hwnd, _Out_ uint32 *pid)'),
      OpenProcess: kernel32.func('void * __stdcall OpenProcess(uint32 access, bool inherit, uint32 pid)'),
      QueryFullProcessImageNameW: kernel32.func('bool __stdcall QueryFullProcessImageNameW(void *process, uint32 flags, _Out_ char16_t *buf, _Inout_ uint32 *size)'),
      CloseHandle: kernel32.func('bool __stdcall CloseHandle(void *handle)'),
      DwmGetRect: dwmapi.func('DwmGetWindowAttribute', 'int', ['void *', 'uint32', koffi.out(koffi.pointer(RECT)), 'uint32']),
      DwmGetInt: dwmapi.func('DwmGetWindowAttribute', 'int', ['void *', 'uint32', koffi.out(koffi.pointer('int32')), 'uint32']),
      GetWindowRect: user32.func('bool __stdcall GetWindowRect(void *hwnd, _Out_ RECT *r)'),
      WindowFromPoint: user32.func('void * __stdcall WindowFromPoint(POINT point)'),
      GetAncestor: user32.func('void * __stdcall GetAncestor(void *hwnd, uint32 flags)'),
      SetForegroundWindow: user32.func('bool __stdcall SetForegroundWindow(void *hwnd)'),
      ShowWindow: user32.func('bool __stdcall ShowWindow(void *hwnd, int cmd)'),
      ShowWindowAsync: user32.func('bool __stdcall ShowWindowAsync(void *hwnd, int cmd)'),
      keybd_event: user32.func('void __stdcall keybd_event(uint8 vk, uint8 scan, uint32 flags, uintptr extra)'),
    };
  } catch (e) {
    console.warn('[winsnap] koffi 不可用，仅吸附屏幕边缘:', e.message);
    api = false;
  }
  return api;
}

function readWindowText(a, hwnd) {
  const n = a.GetWindowTextW(hwnd, titleBuf, titleBuf.length / 2);
  return n > 0 ? utf16(titleBuf, n) : '';
}

function readClassName(a, hwnd) {
  const n = a.GetClassNameW(hwnd, classBuf, classBuf.length / 2);
  return n > 0 ? utf16(classBuf, n) : '';
}

// EnumWindows 回调只收地址，窗口属性在枚举返回后再查：
// 不在回调里再进 koffi 调 user32/dwmapi，避免回调重入和长时间占用原生回调栈。
function enumWindows() {
  const a = init(); if (!a) return [];
  if (!enumCallback) {
    enumCallback = koffi.register((hwnd) => {
      if (enumSink) {
        try { enumSink.push(String(koffi.address(hwnd))); } catch (_) { /* 窗口已消失 */ }
      }
      return true;
    }, koffi.pointer(a.EnumWindowsProc));
  }
  const out = [];
  enumSink = out;
  try { a.EnumWindows(enumCallback, 0); } finally { enumSink = null; }
  return out;
}

function hwndOf(addr) { return koffi.as(BigInt(addr), 'void *'); }

function pointerAddress(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'bigint') return value.toString();
  try { return String(koffi.address(value)); } catch (_) { return ''; }
}

// pid → 进程名 60 秒缓存：每秒枚举窗口时不再对每个窗口都 OpenProcess + 查询镜像路径。
// 标题/类名/矩形仍然实时读取（前台识别依赖标题变化），这里只缓存稳定的进程身份。
const PROCESS_NAME_TTL_MS = 60 * 1000;
const PROCESS_NAME_MAX = 512;
const processNameCache = new Map();

function processNameOf(a, pid) {
  const key = String(pid);
  const now = Date.now();
  const hit = processNameCache.get(key);
  if (hit && now - hit.at < PROCESS_NAME_TTL_MS) return hit.name;
  let name = '';
  const handle = a.OpenProcess(0x1000 /* QUERY_LIMITED_INFORMATION */, false, pid);
  if (handle) {
    try {
      pathSize[0] = pathBuf.length / 2;
      if (a.QueryFullProcessImageNameW(handle, 0, pathBuf, pathSize)) {
        name = utf16(pathBuf, pathSize[0]).split(/[\\/]/).pop();
      }
    } finally { a.CloseHandle(handle); }
  }
  processNameCache.delete(key);
  processNameCache.set(key, { at: now, name });
  while (processNameCache.size > PROCESS_NAME_MAX) processNameCache.delete(processNameCache.keys().next().value);
  return name;
}

function identityOf(hwnd, a = null) {
  a = a || init(); if (!a) return {};
  const pid = [0];
  const n = a.GetClassNameW(hwnd, classBuf, classBuf.length / 2);
  a.GetWindowThreadProcessId(hwnd, pid);
  return { pid: pid[0], processName: processNameOf(a, pid[0]), cls: n > 0 ? utf16(classBuf, n) : '' };
}

const SKIP_CLASSES = new Set(['Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'Windows.UI.Core.CoreWindow', 'ApplicationFrameWindow_Hidden']);

function rectOf(hwnd, a = null) {
  a = a || init();
  const r = {};
  const hr = a.DwmGetRect(hwnd, 9 /* DWMWA_EXTENDED_FRAME_BOUNDS */, r, 16);
  if (hr !== 0) { if (!a.GetWindowRect(hwnd, r)) return null; }
  if (!(r.right > r.left && r.bottom > r.top)) return null;
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}

// 返回物理像素坐标的窗口列表 [{hwnd(string), title, cls, rect}]，按 Z 序（前→后）
function listWindows(excludeHwnds = []) {
  const a = init();
  if (!a) return [];
  const excl = new Set(excludeHwnds.map(String));
  const out = [];
  for (const addr of enumWindows()) {
    if (excl.has(addr)) continue;
    try {
      const hwnd = hwndOf(addr);
      if (!a.IsWindowVisible(hwnd) || a.IsIconic(hwnd)) continue;
      const ex = Number(a.GetWindowLongPtrW(hwnd, -20));
      if (ex & 0x80) continue; // WS_EX_TOOLWINDOW
      const title = readWindowText(a, hwnd);
      if (!title) continue;
      const cls = readClassName(a, hwnd);
      if (SKIP_CLASSES.has(cls)) continue;
      const cl = [0];
      a.DwmGetInt(hwnd, 14 /* DWMWA_CLOAKED */, cl, 4);
      if (cl[0]) continue;
      const rect = rectOf(hwnd, a);
      if (!rect) continue;
      if (rect.right - rect.left < 120 || rect.bottom - rect.top < 80) continue;
      out.push({ hwnd: addr, title, cls, rect, maximized: !!a.IsZoomed(hwnd) });
    } catch (_) { /* 枚举与查询之间窗口可能已销毁 */ }
  }
  return out;
}

function windowRect(hwndStr) {
  const a = init();
  if (!a) return null;
  try {
    const hwnd = koffi.as(BigInt(hwndStr), 'void *');
    if (!a.IsWindow(hwnd) || !a.IsWindowVisible(hwnd) || a.IsIconic(hwnd)) return null;
    return rectOf(hwnd, a);
  } catch (_) { return null; }
}

// 按标题正则找顶层窗口（包含最小化和隐藏到托盘的），返回 { hwnd, title, visible, iconic } 或 null；可见的优先
function findWindow(pattern, processName = null) {
  const a = init(); if (!a) return null;
  const re = pattern instanceof RegExp ? pattern : new RegExp(pattern, 'i');
  const cands = [];
  for (const addr of enumWindows()) {
    try {
      const hwnd = hwndOf(addr);
      const ex = Number(a.GetWindowLongPtrW(hwnd, -20)); if (ex & 0x80) continue;
      const style = Number(a.GetWindowLongPtrW(hwnd, -16)) >>> 0;
      const visible = !!a.IsWindowVisible(hwnd);
      if (!visible && (style & 0xC00000) !== 0xC00000) continue; // 隐藏窗口只认带标题栏的主窗口
      const title = readWindowText(a, hwnd);
      const identity = processName ? identityOf(hwnd, a) : {};
      if (processName && String(identity.processName).toLowerCase() !== processName.toLowerCase()) continue;
      if (!title || (!processName && !re.test(title))) continue;
      cands.push({ hwnd: addr, title, visible, iconic: !!a.IsIconic(hwnd) });
    } catch (_) { /* 窗口已消失 */ }
  }
  cands.sort((x, y) => Number(y.visible) - Number(x.visible));
  return cands[0] || null;
}
// 当前前台窗口 { hwnd, title } 或 null
function foregroundWindow() {
  const a = init(); if (!a) return null;
  try {
    const hwnd = a.GetForegroundWindow(); if (!hwnd) return null;
    return { hwnd: String(koffi.address(hwnd)), title: readWindowText(a, hwnd), ...identityOf(hwnd, a) };
  } catch (_) { return null; }
}
// 所有带标题的可见顶层窗口（含最小化） [{hwnd,title}]
function titledWindows() {
  const a = init(); if (!a) return [];
  const out = [];
  for (const addr of enumWindows()) {
    try {
      const hwnd = hwndOf(addr);
      if (!a.IsWindowVisible(hwnd)) continue;
      const ex = Number(a.GetWindowLongPtrW(hwnd, -20)); if (ex & 0x80) continue;
      const title = readWindowText(a, hwnd); if (!title) continue;
      out.push({ hwnd: addr, title, iconic: !!a.IsIconic(hwnd), ...identityOf(hwnd, a) });
    } catch (_) { /* 窗口已消失 */ }
  }
  return out;
}
function focusWindow(hwndStr) {
  const a = init(); if (!a) return false;
  try {
    const hwnd = koffi.as(BigInt(hwndStr), 'void *');
    if (!a.IsWindowVisible(hwnd)) a.ShowWindow(hwnd, 5 /* SW_SHOW */);
    if (a.IsIconic(hwnd)) a.ShowWindow(hwnd, 9 /* SW_RESTORE */);
    return !!a.SetForegroundWindow(hwnd);
  } catch (_) { return false; }
}
// 普通打开应用：恢复是跨线程请求，不同步等待目标 UI；不用 Alt 解锁，避免进入菜单模式。
// 恢复最小化窗口有延迟，等待后重试，并核对真正的前台窗口。
async function activateWindow(hwndStr) {
  const a = init(); if (!a) return false;
  try {
    const hwnd = koffi.as(BigInt(hwndStr), 'void *');
    if (!a.IsWindow(hwnd)) return false;
    if (a.IsIconic(hwnd)) a.ShowWindowAsync(hwnd, 9);
    else if (!a.IsWindowVisible(hwnd)) a.ShowWindowAsync(hwnd, 5);
    for (const delay of [0, 80, 160, 240]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      if (!a.IsWindow(hwnd)) return false;
      a.SetForegroundWindow(hwnd);
      if (!a.IsIconic(hwnd) && a.IsWindowVisible(hwnd) && String(koffi.address(a.GetForegroundWindow())) === String(hwndStr)) return true;
    }
    return false;
  } catch (_) { return false; }
}
// 切到窗口并确认它真的到了前台；Windows 不让后台进程抢焦点时，按一下 Alt 解锁再试
function bringToFront(hwndStr) {
  const a = init(); if (!a) return false;
  try {
    const hwnd = koffi.as(BigInt(hwndStr), 'void *');
    if (!a.IsWindow(hwnd)) return false;
    if (!a.IsWindowVisible(hwnd)) a.ShowWindow(hwnd, 5 /* SW_SHOW，托盘里藏着的 */);
    if (a.IsIconic(hwnd)) a.ShowWindow(hwnd, 9 /* SW_RESTORE */);
    const front = () => String(koffi.address(a.GetForegroundWindow())) === String(hwndStr);
    a.SetForegroundWindow(hwnd); if (front()) return true;
    a.keybd_event(0x12, 0, 0, 0); a.keybd_event(0x12, 0, 2, 0);
    a.SetForegroundWindow(hwnd); return front();
  } catch (_) { return false; }
}
// 往当前前台窗口按 Ctrl+V（再按回车）
async function pasteKeys(enter, expectedHwnd, stopped = () => false) {
  const a = init(); if (!a) return false;
  const stillFocused = () => !stopped() && expectedHwnd && String(koffi.address(a.GetForegroundWindow())) === String(expectedHwnd);
  if (!stillFocused()) return false;
  a.keybd_event(0x11, 0, 0, 0); a.keybd_event(0x56, 0, 0, 0); a.keybd_event(0x56, 0, 2, 0); a.keybd_event(0x11, 0, 2, 0);
  if (enter) {
    await new Promise((resolve) => setTimeout(resolve, 600));
    if (!stillFocused()) return false;
    a.keybd_event(0x0D, 0, 0, 0); a.keybd_event(0x0D, 0, 2, 0);
  }
  return true;
}
// 原样按一下某个键（发给当前前台窗口）；Esc 仲裁时把不属于桌宠的那一下还回去
function tapKey(vk) {
  const a = init(); if (!a) return false;
  try { a.keybd_event(vk, 0, 0, 0); a.keybd_event(vk, 0, 2, 0); return true; } catch (_) { return false; }
}
function available() { return !!init(); }

// Electron 的弹出菜单是 Chromium 自绘窗口：本进程、无标题、类名 Chrome_WidgetWin_1
// （Win32 原生菜单的 #32768 在这里恒不存在，别用它探测）。返回本进程当前开着的菜单列矩形，
// 供交接菜单在原地重弹时定位；koffi 不可用时返回 null，调用方退化为旧行为。
function menuWindows() {
  const a = init(); if (!a) return null;
  const out = [];
  for (const addr of enumWindows()) {
    try {
      const hwnd = hwndOf(addr);
      if (!a.IsWindowVisible(hwnd)) continue;
      const pid = [0]; a.GetWindowThreadProcessId(hwnd, pid);
      if (pid[0] !== process.pid) continue;
      if (readClassName(a, hwnd) !== 'Chrome_WidgetWin_1') continue;
      if (readWindowText(a, hwnd)) continue; // 有标题的是普通窗口
      const r = rectOf(hwnd, a); if (r) out.push(r);
    } catch (_) { /* window disappeared */ }
  }
  return out;
}

// WS_VISIBLE remains set when fullscreen video covers the taskbar. Probe its actual
// screen surface, including when the pet or a small floating window has focus.
function coveredByFullscreen(a, taskbarAddr, rect, monitor) {
  const left = Math.max(rect.left, monitor.left), top = Math.max(rect.top, monitor.top);
  const right = Math.min(rect.right, monitor.right), bottom = Math.min(rect.bottom, monitor.bottom);
  if (right <= left || bottom <= top) return false;
  const horizontal = right - left >= bottom - top;
  for (const fraction of [0.15, 0.5, 0.85]) {
    const point = { x: Math.floor(left + (right - left) * (horizontal ? fraction : 0.5)), y: Math.floor(top + (bottom - top) * (horizontal ? 0.5 : fraction)) };
    const hit = a.WindowFromPoint(point);
    if (!hit) continue;
    const root = a.GetAncestor(hit, 2 /* GA_ROOT */);
    if (!root || pointerAddress(root) === String(taskbarAddr)) continue;
    const cls = readClassName(a, root);
    if (/^(Progman|WorkerW|Shell_TrayWnd|Shell_SecondaryTrayWnd)$/.test(cls)) continue;
    // Both APIs use the calling process's DPI coordinate system. DWM bounds do not.
    const bounds = {};
    if (a.GetWindowRect(root, bounds) && coversMonitor(bounds, monitor)) return true;
  }
  return false;
}

// 只读查询任务栏状态与所属显示器；不修改系统自动隐藏设置。
function taskbars() {
  const a = init(); if (!a) return null;
  const out = [];
  let failed = false;
  for (const addr of enumWindows()) {
    try {
      const hwnd = hwndOf(addr);
      if (!/^Shell_(Secondary)?TrayWnd$/.test(readClassName(a, hwnd))) continue;
      const info = { cbSize: koffi.sizeof(a.MONITORINFO) };
      if (!a.GetMonitorInfoW(a.MonitorFromWindow(hwnd, 2), info)) { failed = true; continue; }
      const rect = {}; if (!a.GetWindowRect(hwnd, rect)) { failed = true; continue; }
      const monitor = info.rcMonitor;
      const horizontal = rect.right - rect.left >= rect.bottom - rect.top;
      const edge = horizontal
        ? (Math.abs(rect.top - monitor.top) < Math.abs(rect.bottom - monitor.bottom) ? 'top' : 'bottom')
        : (Math.abs(rect.left - monitor.left) < Math.abs(rect.right - monitor.right) ? 'left' : 'right');
      const state = a.SHAppBarMessage(4, { cbSize: koffi.sizeof(a.APPBARDATA) });
      out.push({ rect, monitor, edge, visible: !!a.IsWindowVisible(hwnd), autoHide: !!(Number(state) & 1), occludedByFullscreen: coveredByFullscreen(a, addr, rect, monitor) });
    } catch (_) { failed = true; }
  }
  return failed ? null : out;
}

module.exports = { listWindows, windowRect, available, focusWindow, activateWindow, findWindow, foregroundWindow, titledWindows, taskbars, bringToFront, pasteKeys, menuWindows, tapKey };
