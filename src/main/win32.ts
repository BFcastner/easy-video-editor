// Small Windows helpers (through the koffi FFI library): which window is in front, where it is,
// which monitor it's on, and GPU scheduling priority for the recording process.
// Every function fails soft: on other systems, or if anything goes wrong, it returns null/false.

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface WinInfo {
  hwnd: number
  pid: number
  title: string
  exe: string
  client: Rect // client area, physical screen pixels
  monitor: number // HMONITOR
  monitorRect: Rect // physical pixels
  fullscreen: boolean // covers its whole monitor
  minimized: boolean
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type Fn = (...args: any[]) => any

interface Api {
  koffi: any
  GetForegroundWindow: Fn
  GetWindowThreadProcessId: Fn
  GetWindowTextW: Fn
  GetClassNameW: Fn
  IsWindow: Fn
  IsIconic: Fn
  GetClientRect: Fn
  ClientToScreen: Fn
  MonitorFromWindow: Fn
  MonitorFromPoint: Fn
  GetMonitorInfoW: Fn
  SetForegroundWindow: Fn
  OpenProcess: Fn
  CloseHandle: Fn
  QueryFullProcessImageNameW: Fn
  D3DKMTSetProcessSchedulingPriorityClass: Fn | null
}

let api: Api | null | undefined

function load(): Api | null {
  if (api !== undefined) return api
  api = null
  if (process.platform !== 'win32') return null
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require('koffi')
    const user32 = koffi.load('user32.dll')
    const kernel32 = koffi.load('kernel32.dll')
    koffi.struct('EVE_RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' })
    koffi.struct('EVE_POINT', { x: 'int32', y: 'int32' })
    koffi.struct('EVE_MONITORINFO', { cbSize: 'uint32', rcMonitor: 'EVE_RECT', rcWork: 'EVE_RECT', dwFlags: 'uint32' })
    let d3dkmt: Fn | null = null
    try {
      const gdi32 = koffi.load('gdi32.dll')
      d3dkmt = gdi32.func('int32 D3DKMTSetProcessSchedulingPriorityClass(uintptr_t hProcess, int32 priority)')
    } catch {
      d3dkmt = null
    }
    api = {
      koffi,
      GetForegroundWindow: user32.func('uintptr_t GetForegroundWindow()'),
      GetWindowThreadProcessId: user32.func('uint32 GetWindowThreadProcessId(uintptr_t hWnd, _Out_ uint32 *pid)'),
      GetWindowTextW: user32.func('int GetWindowTextW(uintptr_t hWnd, _Out_ uint8_t *buf, int maxCount)'),
      GetClassNameW: user32.func('int GetClassNameW(uintptr_t hWnd, _Out_ uint8_t *buf, int maxCount)'),
      IsWindow: user32.func('int IsWindow(uintptr_t hWnd)'),
      IsIconic: user32.func('int IsIconic(uintptr_t hWnd)'),
      GetClientRect: user32.func('int GetClientRect(uintptr_t hWnd, _Out_ EVE_RECT *rect)'),
      ClientToScreen: user32.func('int ClientToScreen(uintptr_t hWnd, _Inout_ EVE_POINT *pt)'),
      MonitorFromWindow: user32.func('uintptr_t MonitorFromWindow(uintptr_t hWnd, uint32 flags)'),
      MonitorFromPoint: user32.func('uintptr_t MonitorFromPoint(EVE_POINT pt, uint32 flags)'),
      GetMonitorInfoW: user32.func('int GetMonitorInfoW(uintptr_t hMonitor, _Inout_ EVE_MONITORINFO *mi)'),
      SetForegroundWindow: user32.func('int SetForegroundWindow(uintptr_t hWnd)'),
      OpenProcess: kernel32.func('uintptr_t OpenProcess(uint32 access, int inherit, uint32 pid)'),
      CloseHandle: kernel32.func('int CloseHandle(uintptr_t h)'),
      QueryFullProcessImageNameW: kernel32.func('int QueryFullProcessImageNameW(uintptr_t h, uint32 flags, _Out_ uint8_t *buf, _Inout_ uint32 *size)'),
      D3DKMTSetProcessSchedulingPriorityClass: d3dkmt
    }
  } catch (e) {
    console.log('[win32] helpers unavailable:', (e as Error).message)
    api = null
  }
  return api
}

export const win32Available = (): boolean => !!load()

const MONITOR_DEFAULTTONEAREST = 2
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
const PROCESS_SET_INFORMATION = 0x0200
const PROCESS_QUERY_INFORMATION = 0x0400

const num = (v: unknown): number => (typeof v === 'bigint' ? Number(v) : Number(v || 0))

function wstr(fn: Fn, hwnd: number, max = 512): string {
  const buf = Buffer.alloc(max * 2)
  const n = fn(hwnd, buf, max)
  return n > 0 ? buf.toString('utf16le', 0, n * 2) : ''
}

export function foregroundWindow(): number {
  const a = load()
  if (!a) return 0
  try {
    return num(a.GetForegroundWindow())
  } catch {
    return 0
  }
}

function monitorInfo(a: Api, hmon: number): Rect | null {
  const mi = { cbSize: a.koffi.sizeof('EVE_MONITORINFO'), rcMonitor: { left: 0, top: 0, right: 0, bottom: 0 }, rcWork: { left: 0, top: 0, right: 0, bottom: 0 }, dwFlags: 0 }
  if (!a.GetMonitorInfoW(hmon, mi)) return null
  const r = mi.rcMonitor
  return { x: r.left, y: r.top, w: r.right - r.left, h: r.bottom - r.top }
}

function exeOf(a: Api, pid: number): string {
  const h = num(a.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid))
  if (!h) return ''
  try {
    const buf = Buffer.alloc(1024 * 2)
    const size = [1024]
    if (!a.QueryFullProcessImageNameW(h, 0, buf, size)) return ''
    const full = buf.toString('utf16le', 0, size[0] * 2)
    return full.split(/[\\/]/).pop() || ''
  } finally {
    a.CloseHandle(h)
  }
}

const SHELL_CLASSES = new Set(['Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd', 'Windows.UI.Core.CoreWindow', 'XamlExplorerHostIslandWindow'])

/** Details of a top-level window, or null if it isn't a normal app window. */
export function windowInfo(hwnd: number): WinInfo | null {
  const a = load()
  if (!a || !hwnd) return null
  try {
    if (!a.IsWindow(hwnd)) return null
    const cls = wstr(a.GetClassNameW, hwnd, 256)
    if (SHELL_CLASSES.has(cls)) return null
    const pidOut = [0]
    a.GetWindowThreadProcessId(hwnd, pidOut)
    const pid = pidOut[0]
    const rc = { left: 0, top: 0, right: 0, bottom: 0 }
    a.GetClientRect(hwnd, rc)
    const pt = { x: 0, y: 0 }
    a.ClientToScreen(hwnd, pt)
    const client = { x: pt.x, y: pt.y, w: rc.right - rc.left, h: rc.bottom - rc.top }
    const monitor = num(a.MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST))
    const monitorRect = monitorInfo(a, monitor) || client
    const fullscreen =
      client.x <= monitorRect.x && client.y <= monitorRect.y &&
      client.x + client.w >= monitorRect.x + monitorRect.w && client.y + client.h >= monitorRect.y + monitorRect.h
    return {
      hwnd,
      pid,
      title: wstr(a.GetWindowTextW, hwnd),
      exe: exeOf(a, pid),
      client,
      monitor,
      monitorRect,
      fullscreen,
      minimized: !!a.IsIconic(hwnd)
    }
  } catch (e) {
    console.log('[win32] windowInfo failed:', (e as Error).message)
    return null
  }
}

/** HMONITOR of the monitor containing a physical-pixel point. */
export function monitorAt(x: number, y: number): number {
  const a = load()
  if (!a) return 0
  try {
    return num(a.MonitorFromPoint({ x: Math.round(x), y: Math.round(y) }, MONITOR_DEFAULTTONEAREST))
  } catch {
    return 0
  }
}

export function focusWindow(hwnd: number): boolean {
  const a = load()
  if (!a || !hwnd) return false
  try {
    return !!a.SetForegroundWindow(hwnd)
  } catch {
    return false
  }
}

/**
 * Ask Windows to give a process's graphics work "high" priority, so capture and encoding keep up
 * while a game uses the GPU. ("Realtime" is avoided: it can freeze NVIDIA's encoder.)
 */
export function raiseGpuPriority(pid: number): boolean {
  const a = load()
  if (!a || !a.D3DKMTSetProcessSchedulingPriorityClass || !pid) return false
  const h = num(a.OpenProcess(PROCESS_SET_INFORMATION | PROCESS_QUERY_INFORMATION, 0, pid))
  if (!h) return false
  try {
    const HIGH = 4
    return a.D3DKMTSetProcessSchedulingPriorityClass(h, HIGH) === 0
  } catch {
    return false
  } finally {
    a.CloseHandle(h)
  }
}
