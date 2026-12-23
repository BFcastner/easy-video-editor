// The small windows used while recording. Most are hidden from screen capture (so only you see
// them); the drawing layer and the test pattern are deliberately captured.
import { BrowserWindow, ipcMain, screen, type Display } from 'electron'
import { join } from 'path'
import { focusWindow, foregroundWindow } from './win32'

export type OverlayMode = 'bar' | 'outline' | 'select' | 'draw' | 'drawbar' | 'keepalive' | 'bench'

function overlayUrl(win: BrowserWindow, mode: OverlayMode): void {
  const dev = process.env['ELECTRON_RENDERER_URL']
  if (dev) void win.loadURL(`${dev}/overlay.html?mode=${mode}`)
  else void win.loadFile(join(__dirname, '../renderer/overlay.html'), { query: { mode } })
}

interface OverlayOpts {
  protect?: boolean // hide from screen capture (default true)
  clickThrough?: boolean
  focusable?: boolean
  movable?: boolean
  level?: number // stacking among our own always-on-top windows
}

export function makeOverlay(bounds: Electron.Rectangle, mode: OverlayMode, o: OverlayOpts = {}): BrowserWindow {
  const w = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: mode !== 'bench',
    backgroundColor: mode === 'bench' ? '#000000' : '#00000000',
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    movable: !!o.movable,
    focusable: o.focusable ?? false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    show: false,
    title: mode === 'bar' ? 'Recording' : '',
    webPreferences: {
      preload: join(__dirname, '../preload/overlay.js'),
      sandbox: false,
      contextIsolation: true,
      backgroundThrottling: false
    }
  })
  // Hide our own widgets from every screen capture, including our own recording.
  if (o.protect !== false) w.setContentProtection(true)
  w.setAlwaysOnTop(true, 'screen-saver', o.level ?? 1)
  w.setVisibleOnAllWorkspaces(true)
  if (o.clickThrough) w.setIgnoreMouseEvents(true)
  w.setBounds(bounds)
  overlayUrl(w, mode)
  return w
}

export function shown(w: BrowserWindow, focus = false): Promise<void> {
  return new Promise((resolve) => {
    const go = (): void => {
      if (w.isDestroyed()) return resolve()
      if (focus) w.show()
      else w.showInactive()
      resolve()
    }
    if (w.webContents.isLoading()) w.once('ready-to-show', go)
    else go()
  })
}

const alive = (w: BrowserWindow | null): w is BrowserWindow => !!w && !w.isDestroyed()

const send = (w: BrowserWindow | null, ch: string, data: unknown): void => {
  if (!alive(w)) return
  if (w.webContents.isLoading()) w.webContents.once('did-finish-load', () => alive(w) && w.webContents.send(ch, data))
  else w.webContents.send(ch, data)
}

// ---------------------------------------------------------------- REC panel + outline

let barWin: BrowserWindow | null = null
let outlineWin: BrowserWindow | null = null
let keepAliveWin: BrowserWindow | null = null

const BAR_W = 268
const BAR_H = 44
const MINI_W = 150
const MINI_H = 34

export interface OverlayPlan {
  display: Display
  rect: Electron.Rectangle | null // area being recorded (DIP); null = whole display
  game: boolean // recording a game window: no outline, small indicator
  gameIndicator: boolean
  keepAlive: boolean // needed by Windows Graphics Capture on a still screen
  hotkeys: unknown
  drawAvailable: boolean
}

export async function showRecordingOverlays(p: OverlayPlan): Promise<void> {
  closeRecordingOverlays()
  const d = p.display
  const wa = d.workArea
  const ready: Promise<void>[] = []

  if (!p.game) {
    const r = p.rect || d.bounds
    const pad = 5
    const outlineBounds = p.rect ? { x: r.x - pad, y: r.y - pad, width: r.width + pad * 2, height: r.height + pad * 2 } : { ...d.bounds }
    outlineWin = makeOverlay(outlineBounds, 'outline', { clickThrough: true })
    send(outlineWin, 'overlay:init', { full: !p.rect })
    ready.push(shown(outlineWin))

    // REC panel just outside the recorded area when there's room; otherwise top-centre inside it.
    let bx = Math.round(r.x + r.width / 2 - BAR_W / 2)
    let by: number
    if (p.rect && r.y - pad - BAR_H - 6 >= wa.y) by = r.y - pad - BAR_H - 6
    else if (p.rect && r.y + r.height + pad + BAR_H + 6 <= wa.y + wa.height) by = r.y + r.height + pad + 6
    else by = Math.max(wa.y + 10, r.y + 12)
    bx = Math.max(wa.x + 4, Math.min(bx, wa.x + wa.width - BAR_W - 4))
    barWin = makeOverlay({ x: bx, y: by, width: BAR_W, height: BAR_H }, 'bar', { movable: true, focusable: true, level: 3 })
  } else {
    // Game: put the full panel on another screen if there is one; otherwise a small REC dot in the corner.
    const other = screen.getAllDisplays().find((x) => x.id !== d.id)
    if (other) {
      const owa = other.workArea
      barWin = makeOverlay({ x: Math.round(owa.x + owa.width / 2 - BAR_W / 2), y: owa.y + 12, width: BAR_W, height: BAR_H }, 'bar', { movable: true, focusable: true, level: 3 })
    } else if (p.gameIndicator) {
      barWin = makeOverlay({ x: d.bounds.x + 12, y: d.bounds.y + 12, width: MINI_W, height: MINI_H }, 'bar', { clickThrough: true, level: 3 })
      send(barWin, 'overlay:init', { mini: true })
    }
  }
  if (barWin) {
    send(barWin, 'overlay:hotkeys', { ...(p.hotkeys as object), drawAvailable: p.drawAvailable })
    ready.push(shown(barWin))
  }
  if (p.keepAlive) {
    // A 2x2 pixel in the screen's bottom-right corner that changes every frame (nearly black),
    // so Windows keeps sending frames even when nothing else on screen moves.
    keepAliveWin = makeOverlay({ x: d.bounds.x + d.bounds.width - 2, y: d.bounds.y + d.bounds.height - 2, width: 2, height: 2 }, 'keepalive', {
      protect: false,
      clickThrough: true,
      level: 0
    })
    ready.push(shown(keepAliveWin))
  }
  await Promise.all(ready)
  // Capture exclusion applies from the next screen refresh: give it a moment.
  await new Promise((res) => setTimeout(res, 350))
}

export function closeRecordingOverlays(): void {
  for (const w of [barWin, outlineWin, keepAliveWin]) if (alive(w)) w.destroy()
  barWin = outlineWin = keepAliveWin = null
  closeDraw()
}

export function sendBar(state: unknown): void {
  send(barWin, 'overlay:state', state)
}

export function sendBarStats(stats: unknown): void {
  send(barWin, 'overlay:stats', stats)
}

// ---------------------------------------------------------------- area picker

let selectWins: BrowserWindow[] = []
let selectResolve: ((r: { displayId: number; rect: { x: number; y: number; w: number; h: number } } | null) => void) | null = null

export function selectArea(): Promise<{ displayId: number; rect: { x: number; y: number; w: number; h: number } } | null> {
  closeSelectors(null)
  return new Promise((resolve) => {
    selectResolve = resolve
    for (const d of screen.getAllDisplays()) {
      const w = makeOverlay({ ...d.bounds }, 'select', { focusable: true })
      send(w, 'overlay:init', { displayId: d.id, width: d.bounds.width, height: d.bounds.height })
      ;(w as BrowserWindow & { displayId?: number }).displayId = d.id
      selectWins.push(w)
      void shown(w, true).then(() => {
        if (!alive(w)) return
        w.setBounds(d.bounds)
        if (screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id === d.id) w.focus()
      })
    }
  })
}

function closeSelectors(result: { displayId: number; rect: { x: number; y: number; w: number; h: number } } | null): void {
  for (const w of selectWins) if (!w.isDestroyed()) w.destroy()
  selectWins = []
  const r = selectResolve
  selectResolve = null
  r?.(result)
}

// ---------------------------------------------------------------- drawing on screen

export interface DrawState {
  tool: 'pen' | 'highlighter' | 'arrow' | 'rect' | 'ellipse' | 'eraser'
  color: string
  size: 1 | 2 | 3
  board: 'none' | 'white' | 'black'
  active: boolean
}

let drawWin: BrowserWindow | null = null
let drawBar: BrowserWindow | null = null
let drawDisplay: Display | null = null
let drawState: DrawState = { tool: 'pen', color: '#ff3b30', size: 2, board: 'none', active: false }
let prevForeground = 0

export const drawIsActive = (): boolean => drawState.active

function pushDrawState(): void {
  send(drawWin, 'overlay:draw', drawState)
  send(drawBar, 'overlay:draw', drawState)
}

/** Turn drawing mode on (on the recorded screen) or off. Drawings stay until cleared. */
export async function setDrawing(on: boolean, display: Display | null): Promise<void> {
  if (on) {
    if (!display) return
    if (!alive(drawWin) || drawDisplay?.id !== display.id) {
      closeDraw()
      drawDisplay = display
      // NOT hidden from capture: what you draw is part of the video.
      drawWin = makeOverlay({ ...display.bounds }, 'draw', { protect: false, focusable: true, level: 0 })
      const bw = Math.min(880, display.workArea.width - 20)
      drawBar = makeOverlay(
        { x: Math.round(display.workArea.x + display.workArea.width / 2 - bw / 2), y: display.workArea.y + display.workArea.height - 70, width: bw, height: 56 },
        'drawbar',
        { focusable: true, movable: true, level: 3 }
      )
      await Promise.all([shown(drawWin), shown(drawBar)])
      drawWin.setBounds(display.bounds)
    }
    if (!drawState.active) prevForeground = foregroundWindow()
    drawState = { ...drawState, active: true }
    drawWin!.setIgnoreMouseEvents(false)
    drawWin!.setFocusable(true)
    if (alive(drawBar)) drawBar.showInactive()
    drawWin!.focus()
    pushDrawState()
  } else {
    if (!drawState.active) return
    drawState = { ...drawState, active: false }
    if (alive(drawWin)) {
      drawWin.setIgnoreMouseEvents(true)
      drawWin.setFocusable(false)
      drawWin.blur()
    }
    if (alive(drawBar)) drawBar.hide()
    pushDrawState()
    if (prevForeground) focusWindow(prevForeground)
  }
}

export function closeDraw(): void {
  for (const w of [drawWin, drawBar]) if (alive(w)) w.destroy()
  drawWin = drawBar = null
  drawDisplay = null
  drawState = { ...drawState, active: false, board: 'none' }
}

// ---------------------------------------------------------------- speed-test pattern

export async function openBenchWindow(d: Display): Promise<BrowserWindow> {
  const w = makeOverlay({ ...d.bounds }, 'bench', { protect: false, clickThrough: true, level: 0 })
  await shown(w)
  w.setBounds(d.bounds)
  return w
}

// ---------------------------------------------------------------- wiring

export function setupOverlayIpc(onAction: (what: 'pause' | 'stop' | 'draw') => void): void {
  ipcMain.on('overlay:selected', (e, rect: { x: number; y: number; w: number; h: number } | null) => {
    const w = BrowserWindow.fromWebContents(e.sender) as (BrowserWindow & { displayId?: number }) | null
    closeSelectors(rect && w?.displayId !== undefined ? { displayId: w.displayId, rect } : null)
  })
  ipcMain.on('overlay:action', (_e, what: 'pause' | 'stop' | 'draw') => onAction(what))
  ipcMain.on('overlay:drawSet', (_e, patch: Partial<DrawState> & { cmd?: 'undo' | 'clear' | 'done' }) => {
    const { cmd, ...rest } = patch || {}
    if (cmd === 'done') {
      void setDrawing(false, null)
      return
    }
    if (cmd) {
      send(drawWin, 'overlay:drawCmd', cmd)
      return
    }
    drawState = { ...drawState, ...rest, active: drawState.active }
    pushDrawState()
  })
}
