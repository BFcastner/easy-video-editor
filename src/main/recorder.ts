// Screen recorder (main process): runs FFmpeg to capture video, keeps an eye on smoothness and
// free disk space, handles the hotkeys and on-screen widgets, and joins everything into the
// final MP4. Choosing the capture method / encoder lives in recorderProbe.ts.
import { app, BrowserWindow, desktopCapturer, globalShortcut, ipcMain, screen, session, shell, type Display } from 'electron'
import { spawn, type ChildProcess } from 'child_process'
import { appendFile, mkdir, rm, stat, statfs, writeFile } from 'fs/promises'
import { existsSync } from 'fs'
import { constants as osConstants, setPriority } from 'os'
import { join } from 'path'
import { ffmpegPath, ffprobePath, run } from './ffmpeg'
import {
  StartEstimator,
  benchArgs,
  buildFinishPlan,
  concatListText,
  encodeParts,
  even,
  parseProgress,
  physicalArea,
  recordArgs,
  type CaptureOptions,
  type RecQuality,
  type RecordedSegment
} from './recordPlan'
import { binaryFor, currentProbe, forgetProbe, hmonitorFor, physBounds, physSize, probe, readCache, setProbeHotkeys, writeCache, type RecProbe } from './recorderProbe'
import {
  closeDraw,
  closeRecordingOverlays,
  drawIsActive,
  openBenchWindow,
  selectArea,
  sendBar,
  sendBarStats,
  setDrawing,
  setupOverlayIpc,
  showRecordingOverlays
} from './recorderOverlays'
import { foregroundWindow, raiseGpuPriority, windowInfo, type WinInfo } from './win32'

export interface RecSettings {
  target: 'screen' | 'area' | 'game'
  displayId: number
  area: { x: number; y: number; w: number; h: number } | null // relative to the display, screen-independent pixels
  fps: 30 | 60
  quality: RecQuality
  drawMouse: boolean
  hideEditor: boolean
  gameIndicator: boolean
}

const isWin = process.platform === 'win32'
const GB = 1024 ** 3

let mainWin: BrowserWindow | null = null
let hotkeys = { toggle: '', pause: '', draw: '' }

// current recording session
let sessionDir = ''
let settings: RecSettings | null = null
let game: WinInfo | null = null
let recordDisplay: Display | null = null
let proc: ChildProcess | null = null
let procStats = { frame: 0, outUs: 0, size: 0, startWall: 0 }
let recordedBytes = 0 // finished segments
let segIndex = 0
let stopping = false
let statsTimer: NodeJS.Timeout | null = null
let pendingForeground = { hwnd: 0, at: 0 }
const writeQueues = new Map<string, Promise<void>>()

export function recordingsDir(): string {
  return join(app.getPath('videos'), 'Easy Video Editor Recordings')
}

async function freeBytes(dir: string): Promise<number> {
  try {
    await mkdir(dir, { recursive: true })
    const s = await statfs(dir)
    return Number(s.bavail) * Number(s.bsize)
  } catch {
    return Infinity
  }
}

function displayById(id: number): Display {
  return screen.getAllDisplays().find((d) => d.id === id) || screen.getPrimaryDisplay()
}

/** Electron display showing a physical-pixel monitor rectangle. */
function displayForMonitor(r: { x: number; y: number; w: number; h: number }): Display {
  const all = screen.getAllDisplays()
  const exact = all.find((d) => {
    const b = physBounds(d)
    return Math.abs(b.x - r.x) <= 2 && Math.abs(b.y - r.y) <= 2 && Math.abs(b.w - r.w) <= 2 && Math.abs(b.h - r.h) <= 2
  })
  if (exact) return exact
  const c = isWin ? screen.screenToDipPoint({ x: r.x + r.w / 2, y: r.y + r.h / 2 }) : { x: r.x + r.w / 2, y: r.y + r.h / 2 }
  return screen.getDisplayNearestPoint(c)
}

function ownWindowHandles(): Set<number> {
  const s = new Set<number>()
  for (const w of BrowserWindow.getAllWindows()) {
    try {
      const b = w.getNativeWindowHandle()
      s.add(b.length >= 8 ? Number(b.readBigUInt64LE(0)) : b.readUInt32LE(0))
    } catch {
      /* ignore */
    }
  }
  return s
}

/** The game to record: the window that was in front when the hotkey was pressed. */
function resolveGame(): WinInfo | null {
  const recent = Date.now() - pendingForeground.at < 5000 ? pendingForeground.hwnd : 0
  const hwnd = recent || foregroundWindow()
  const info = windowInfo(hwnd)
  if (!info || info.pid === process.pid || ownWindowHandles().has(info.hwnd) || info.minimized) return null
  if (info.client.w < 64 || info.client.h < 64) return null
  return info
}

// ---------------------------------------------------------------- capture

type Built = { opts: CaptureOptions; display: Display; rectDip: Electron.Rectangle | null }

function captureOptions(s: RecSettings, p: RecProbe): Built {
  const encoderFor = (backend: CaptureOptions['backend']): CaptureOptions['encoder'] => {
    // The direct GPU paths need GPU frames; other capture methods use the copy-to-memory variants.
    if (backend !== 'wgc' && backend !== 'ddagrab' && p.encoder === 'qsv') return 'qsv-sw'
    if (backend !== 'wgc' && backend !== 'ddagrab' && p.encoder === 'amf') return 'amf-sw'
    return p.encoder
  }
  const base = { fps: s.fps, quality: s.quality, drawMouse: s.drawMouse, x11Display: process.env.DISPLAY }

  if (s.target === 'game' && game) {
    const d = displayForMonitor(game.monitorRect)
    if (p.backend === 'wgc') {
      return {
        opts: { ...base, backend: 'wgc', encoder: encoderFor('wgc'), area: { outputIdx: 0, x: 0, y: 0, w: even(game.client.w), h: even(game.client.h), hwnd: game.hwnd } },
        display: d,
        rectDip: null
      }
    }
    // Older capture methods: record the part of the monitor the game covers.
    const mb = game.monitorRect
    const area = game.fullscreen
      ? null
      : {
          x: Math.max(0, game.client.x - mb.x) / d.scaleFactor,
          y: Math.max(0, game.client.y - mb.y) / d.scaleFactor,
          w: Math.min(game.client.w, mb.w) / d.scaleFactor,
          h: Math.min(game.client.h, mb.h) / d.scaleFactor
        }
    return screenOptions({ ...s, target: area ? 'area' : 'screen', displayId: d.id, area }, p, base, encoderFor)
  }
  return screenOptions(s, p, base, encoderFor)
}

function screenOptions(
  s: RecSettings,
  p: RecProbe,
  base: Pick<CaptureOptions, 'fps' | 'quality' | 'drawMouse' | 'x11Display'>,
  encoderFor: (b: CaptureOptions['backend']) => CaptureOptions['encoder']
): Built {
  const d = displayById(s.displayId)
  const info = p.displays.find((x) => x.id === d.id)
  const { w: pw, h: ph } = physSize(d)
  const areaDip = s.target === 'area' ? s.area : null
  const rel = physicalArea(areaDip || { x: 0, y: 0, w: d.size.width, h: d.size.height }, d.scaleFactor, pw, ph)
  let backend = p.backend
  if (backend === 'ddagrab' && (info?.outputIdx ?? null) === null) backend = 'gdigrab'
  const area: CaptureOptions['area'] = { outputIdx: info?.outputIdx ?? 0, ...rel }
  if (backend === 'wgc') {
    area.monW = pw
    area.monH = ph
    area.hmonitor = hmonitorFor(d) || undefined
    area.monitorIdx = Math.max(0, screen.getAllDisplays().findIndex((x) => x.id === d.id))
  } else if (backend !== 'ddagrab') {
    const abs = physBounds(d)
    area.x += abs.x
    area.y += abs.y
    area.outputIdx = 0
  }
  const rectDip = areaDip ? { x: d.bounds.x + areaDip.x, y: d.bounds.y + areaDip.y, width: areaDip.w, height: areaDip.h } : null
  return { opts: { ...base, backend, encoder: encoderFor(backend), area }, display: d, rectDip }
}

const segPath = (i: number): string => join(sessionDir, `seg-${String(i).padStart(3, '0')}.mkv`)

function startVideo(): Promise<{ ok: boolean; startWall?: number; error?: string }> {
  const p = currentProbe()
  if (!settings || !p) return Promise.resolve({ ok: false, error: 'Recorder is not ready' })
  const { opts } = captureOptions(settings, p)
  const out = segPath(segIndex)
  const args = recordArgs(opts, out)
  const bin = binaryFor(opts.backend)
  console.log('[recorder]', bin.split(/[\\/]/).pop(), args.join(' '))
  const child = spawn(bin, args, { windowsHide: true })
  proc = child
  stopping = false
  procStats = { frame: 0, outUs: 0, size: 0, startWall: 0 }
  // Keep capture and encoding ahead of games: higher CPU priority and "high" GPU priority.
  try {
    if (child.pid) setPriority(child.pid, osConstants.priority.PRIORITY_ABOVE_NORMAL)
  } catch {
    /* ignore */
  }
  if (child.pid && isWin) raiseGpuPriority(child.pid)

  const est = new StartEstimator()
  let err = ''
  let resolved = false
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (resolved) return
      resolved = true
      child.kill()
      resolve({ ok: false, error: 'Screen capture did not start in time.' })
    }, 15000)
    let buf = ''
    child.stdout.on('data', (d: Buffer) => {
      const now = Date.now()
      buf += d.toString()
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        const eq = line.indexOf('=')
        if (eq < 0) continue
        const k = line.slice(0, eq)
        const v = line.slice(eq + 1)
        if (k === 'out_time_us') {
          const us = Number(v)
          if (isFinite(us)) {
            est.report(now, us)
            if (proc === child) procStats.outUs = us
          }
        } else if (k === 'frame' && proc === child) procStats.frame = Number(v) || 0
        else if (k === 'total_size' && proc === child) procStats.size = Number(v) || procStats.size
      }
      if (!resolved && est.ready) {
        resolved = true
        clearTimeout(timer)
        procStats.startWall = est.best
        resolve({ ok: true, startWall: est.best })
      }
    })
    child.stderr.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-4000)))
    child.on('close', (code) => {
      clearTimeout(timer)
      const wasCurrent = proc === child
      if (wasCurrent) proc = null
      if (!resolved) {
        resolved = true
        resolve({ ok: false, error: friendlyError(err) || `Screen capture stopped (${code})` })
        return
      }
      if (wasCurrent && !stopping) {
        // FFmpeg quit by itself mid-recording (game closed, screen mode change, security prompt, disk full...).
        const segment = segIndex
        segIndex++
        void stat(out)
          .then((s) => (recordedBytes += s.size))
          .catch(() => undefined)
        const gameGone = !!(settings?.target === 'game' && game && !windowInfo(game.hwnd))
        mainWin?.webContents.send('rec:videoStopped', {
          error: gameGone ? 'The game was closed.' : friendlyError(err),
          path: out,
          segment,
          final: gameGone
        })
      }
    })
    child.on('error', (e) => {
      if (resolved) return
      resolved = true
      clearTimeout(timer)
      resolve({ ok: false, error: String(e) })
    })
  })
}

function friendlyError(err: string): string {
  if (/No space left|Disk full/i.test(err)) return 'Your disk is full.'
  if (/Output parameters changed/i.test(err)) return 'The screen resolution changed.'
  if (/access denied|AcquireNextFrame failed|ACCESS_LOST/i.test(err)) return 'Windows paused screen capture (for example, a security prompt appeared).'
  if (/Capture item closed/i.test(err)) return 'The window being recorded was closed.'
  return err.trim().split('\n').slice(-2).join(' ').slice(0, 300)
}

function stopVideo(): Promise<{ path: string } | null> {
  const p = proc
  if (!p) return Promise.resolve(null)
  stopping = true
  const out = segPath(segIndex)
  segIndex++
  return new Promise((resolve) => {
    const kill = setTimeout(() => p.kill(), 8000)
    p.once('close', () => {
      clearTimeout(kill)
      void stat(out)
        .then((s) => (recordedBytes += s.size))
        .catch(() => undefined)
        .finally(() => resolve({ path: out }))
    })
    try {
      p.stdin?.write('q')
    } catch {
      p.kill()
    }
  })
}

// ---------------------------------------------------------------- smoothness + disk watch

let lowDiskWarned = false
function startStats(): void {
  stopStats()
  lowDiskWarned = false
  let lastLag = 0
  statsTimer = setInterval(async () => {
    const recorded = recordedBytes + (proc ? procStats.size : 0)
    const free = await freeBytes(sessionDir || recordingsDir())
    let lag = 0
    if (proc && procStats.startWall) lag = Math.max(0, Date.now() - procStats.startWall - procStats.outUs / 1000)
    // "busy" = the encoder is falling behind real time, and getting worse.
    const busy = lag > 2000 && lag >= lastLag
    lastLag = lag
    // Keep room to assemble the final file (it needs about as much space again).
    const disk = free < recorded + 1 * GB ? 'full' : free < recorded + 5 * GB ? 'low' : 'ok'
    const stats = { busy, lagMs: Math.round(lag), recordedBytes: recorded, freeBytes: isFinite(free) ? free : null, disk }
    mainWin?.webContents.send('rec:stats', stats)
    sendBarStats(stats)
    if (disk === 'full' && proc && !stopping) {
      mainWin?.webContents.send('rec:notice', 'Your disk is almost full, so the recording was stopped and saved.')
      hotkey('stop')
    } else if (disk === 'low' && !lowDiskWarned) {
      lowDiskWarned = true
      mainWin?.webContents.send('rec:notice', 'Your disk is getting full. The recording will stop and save itself before it runs out.')
    }
  }, 1000)
}

function stopStats(): void {
  if (statsTimer) clearInterval(statsTimer)
  statsTimer = null
}

// ---------------------------------------------------------------- "Test my PC"

let benchRunning = false
let benchPageFps = 0

async function benchmark(req: { displayId: number; fps: 30 | 60; quality: RecQuality }): Promise<Record<string, unknown>> {
  if (benchRunning || proc) return { ok: false, error: 'Busy' }
  benchRunning = true
  benchPageFps = 0
  let win: BrowserWindow | null = null
  try {
    const p = await probe()
    if (!p.ok) return { ok: false, error: p.error }
    const s: RecSettings = { target: 'screen', displayId: req.displayId, area: null, fps: req.fps, quality: req.quality, drawMouse: true, hideEditor: false, gameIndicator: false }
    const { opts, display } = captureOptions(s, p)
    const dir = join(recordingsDir(), '_recording in progress')
    await mkdir(dir, { recursive: true })
    const out = join(dir, `speed-test-${Date.now()}.mkv`)
    win = await openBenchWindow(display)
    await new Promise((r) => setTimeout(r, 800))
    const SECONDS = 6
    const r = await new Promise<{ ok: boolean; prog: Record<string, string>; err: string }>((resolve) => {
      const child = spawn(binaryFor(opts.backend), benchArgs(opts, SECONDS, out), { windowsHide: true })
      try {
        if (child.pid) setPriority(child.pid, osConstants.priority.PRIORITY_ABOVE_NORMAL)
      } catch {
        /* ignore */
      }
      if (child.pid && isWin) raiseGpuPriority(child.pid)
      let prog: Record<string, string> = {}
      let err = ''
      const kill = setTimeout(() => child.kill(), (SECONDS + 15) * 1000)
      child.stdout.on('data', (d: Buffer) => (prog = { ...prog, ...parseProgress(d.toString()) }))
      child.stderr.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-3000)))
      child.on('close', (code) => {
        clearTimeout(kill)
        resolve({ ok: code === 0, prog, err })
      })
      child.on('error', () => resolve({ ok: false, prog, err }))
    })
    const size = await stat(out)
      .then((x) => x.size)
      .catch(() => Number(r.prog.total_size) || 0)
    void rm(out, { force: true }).catch(() => undefined)
    if (!r.ok && !Number(r.prog.frame)) return { ok: false, error: friendlyError(r.err) || 'The test recording failed.' }
    const frames = Number(r.prog.frame) || 0
    const seconds = Math.max(1, Number(r.prog.out_time_us) / 1e6 || SECONDS)
    const achieved = frames / seconds
    const refresh = Math.round(display.displayFrequency || 60)
    const pageFps = benchPageFps || refresh
    const expected = Math.min(req.fps, refresh, pageFps * 1.03)
    const ratio = expected > 0 ? achieved / expected : 1
    const verdict = ratio >= 0.95 ? 'smooth' : ratio >= 0.85 ? 'mostly' : 'struggling'
    const bytesPerMin = (size / seconds) * 60
    const free = await freeBytes(recordingsDir())
    // The final file needs about as much space again while it is put together.
    const minutesLeft = isFinite(free) && bytesPerMin > 0 ? Math.max(0, (free - 2 * GB) / (bytesPerMin * 2)) : null
    const result = {
      ok: true,
      verdict,
      fps: Math.round(achieved * 10) / 10,
      target: req.fps,
      refresh,
      pageFps: Math.round(pageFps),
      width: opts.area.w,
      height: opts.area.h,
      encoderLabel: p.encoderLabel,
      smoothCapture: p.smoothCapture,
      mbPerMin: Math.round((bytesPerMin / 1024 ** 2) * 10) / 10,
      freeGB: isFinite(free) ? Math.round(free / GB) : null,
      minutesLeft: minutesLeft === null ? null : Math.round(minutesLeft),
      at: Date.now(),
      settingsKey: `${display.id}:${req.fps}:${req.quality}`
    }
    writeCache({ bench: result })
    return result
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  } finally {
    if (win && !win.isDestroyed()) win.destroy()
    benchRunning = false
  }
}

// ---------------------------------------------------------------- finishing

async function videoInfo(path: string): Promise<{ duration: number; w: number; h: number }> {
  try {
    const { stdout } = await run(ffprobePath, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', path])
    const j = JSON.parse(stdout.toString())
    const s = (j.streams || [])[0] || {}
    return { duration: parseFloat(j.format?.duration) || 0, w: Number(s.width) || 0, h: Number(s.height) || 0 }
  } catch {
    return { duration: 0, w: 0, h: 0 }
  }
}

function stamp(): string {
  const d = new Date()
  const z = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}-${z(d.getMinutes())}-${z(d.getSeconds())}`
}

interface FinishSegment {
  video: string
  wallDuration: number
  mic?: string
  micOffset?: number
  desk?: string
  deskOffset?: number
}

async function finish(segs: FinishSegment[]): Promise<{ ok: boolean; error?: string; video?: string; mic?: string; desk?: string }> {
  const usable: (RecordedSegment & { w: number; h: number })[] = []
  for (const s of segs) {
    if (!existsSync(s.video)) continue
    const vi = await videoInfo(s.video)
    const duration = vi.duration || s.wallDuration
    if (duration < 0.05) continue
    usable.push({
      video: s.video,
      duration,
      w: vi.w,
      h: vi.h,
      mic: s.mic && existsSync(s.mic) ? s.mic : undefined,
      micOffset: s.micOffset,
      desk: s.desk && existsSync(s.desk) ? s.desk : undefined,
      deskOffset: s.deskOffset
    })
  }
  if (!usable.length) return { ok: false, error: 'Nothing was recorded.' }
  const dir = recordingsDir()
  await mkdir(dir, { recursive: true })
  const name = `Recording ${stamp()}`
  const out = join(dir, `${name}.mp4`)
  const list = join(sessionDir, 'segments.txt')
  await writeFile(list, concatListText(usable.map((u) => u.video)))

  // Parts of different sizes (resolution changed mid-recording) can't simply be joined: re-encode once.
  const first = usable[0]
  const mixed = usable.some((u) => u.w && first.w && (u.w !== first.w || u.h !== first.h))
  const p = currentProbe()
  let bin = ffmpegPath
  let reencode
  if (mixed && p && settings) {
    const enc = p.encoder === 'amf' ? 'amf-sw' : p.encoder === 'qsv' ? 'qsv-sw' : p.encoder
    const parts = encodeParts(enc, settings.quality, settings.fps, false)
    reencode = { w: even(first.w), h: even(first.h), fps: settings.fps, encArgs: parts.args }
    bin = binaryFor(p.backend)
  }
  const plan = buildFinishPlan(usable, list, out, reencode)
  try {
    await run(bin, plan.args)
  } catch (e) {
    return { ok: false, error: `Couldn't save the recording: ${(e as Error).message.slice(-400)}` }
  }
  // Separate sound files for the editor's Voice and Clip-sound tracks.
  const result: { ok: boolean; video: string; mic?: string; desk?: string } = { ok: true, video: out }
  const tracksDir = join(dir, 'Separate sound tracks')
  for (const kind of ['mic', 'desk'] as const) {
    const i = plan.audioTracks.indexOf(kind)
    if (i < 0) continue
    await mkdir(tracksDir, { recursive: true })
    const tp = join(tracksDir, `${name} - ${kind === 'mic' ? 'Microphone' : 'Desktop sound'}.m4a`)
    try {
      await run(ffmpegPath, ['-hide_banner', '-y', '-loglevel', 'error', '-i', out, '-map', `0:a:${i}`, '-c', 'copy', '-movflags', '+faststart', tp])
      result[kind] = tp
    } catch {
      /* the MP4 still has every track */
    }
  }
  void rm(sessionDir, { recursive: true, force: true }).catch(() => undefined)
  return result
}

// ---------------------------------------------------------------- hotkeys

/** Run the app window's hotkey handler as a user action (needed to open desktop sound capture). */
function hotkey(what: 'toggle' | 'pause' | 'stop' | 'draw'): void {
  if (what === 'draw') {
    void toggleDraw()
    return
  }
  if (!mainWin || mainWin.isDestroyed()) return
  if (what === 'toggle') pendingForeground = { hwnd: foregroundWindow(), at: Date.now() }
  mainWin.webContents.executeJavaScript(`window.__recHotkey && window.__recHotkey(${JSON.stringify(what)})`, true).catch(() => {
    mainWin?.webContents.send('rec:hotkey', what)
  })
}

async function toggleDraw(): Promise<void> {
  if (!settings || !recordDisplay) {
    mainWin?.webContents.send('rec:notice', 'Drawing works while you are recording.')
    return
  }
  const p = currentProbe()
  if (settings.target === 'game' && p?.backend === 'wgc') {
    mainWin?.webContents.send('rec:notice', "Drawing isn't available in game mode. Use screen or area recording to draw.")
    return
  }
  await setDrawing(!drawIsActive(), recordDisplay)
}

function registerHotkeys(): void {
  hotkeys = { toggle: '', pause: '', draw: '' }
  // Windows reserves plain F12 on some PCs, so fall back to F9 if it can't be taken.
  for (const [toggle, pause] of [
    ['F12', 'Shift+F12'],
    ['F9', 'Shift+F9']
  ]) {
    try {
      if (globalShortcut.register(toggle, () => hotkey('toggle'))) {
        const okPause = globalShortcut.register(pause, () => hotkey('pause'))
        hotkeys.toggle = toggle
        hotkeys.pause = okPause ? pause : ''
        break
      }
    } catch {
      /* try the next pair */
    }
  }
  for (const k of ['CommandOrControl+Shift+D', 'CommandOrControl+Alt+D']) {
    try {
      if (globalShortcut.register(k, () => hotkey('draw'))) {
        hotkeys.draw = k.replace('CommandOrControl', 'Ctrl')
        break
      }
    } catch {
      /* next */
    }
  }
  setProbeHotkeys(hotkeys)
}

// ---------------------------------------------------------------- wiring

export function setupRecorder(win: BrowserWindow): void {
  mainWin = win
  registerHotkeys()
  app.on('will-quit', () => {
    globalShortcut.unregisterAll()
    proc?.kill()
  })
  setupOverlayIpc((what) => hotkey(what))
  ipcMain.on('overlay:benchFps', (_e, fps: number) => (benchPageFps = fps))

  // Desktop sound comes from the system's "what you hear" loopback.
  session.defaultSession.setDisplayMediaRequestHandler(
    (_req, cb) => {
      desktopCapturer
        .getSources({ types: ['screen'] })
        .then((srcs) => cb(srcs[0] ? { video: srcs[0], audio: isWin ? 'loopback' : undefined } : {}))
        .catch(() => cb({}))
    },
    { useSystemPicker: false }
  )

  ipcMain.handle('rec:probe', (_e, force?: boolean) => {
    if (force) forgetProbe()
    return probe(!!force)
  })
  ipcMain.handle('rec:lastBench', () => readCache()?.bench || null)
  ipcMain.handle('rec:benchmark', (_e, req) => benchmark(req))
  ipcMain.handle('rec:selectArea', async () => {
    const wasVisible = mainWin?.isVisible() && !mainWin.isMinimized()
    mainWin?.minimize()
    const r = await selectArea()
    if (wasVisible) {
      mainWin?.restore()
      mainWin?.focus()
    }
    return r
  })

  ipcMain.handle('rec:begin', async (_e, s: RecSettings) => {
    const p = await probe()
    if (!p.ok) return { ok: false, error: p.error }
    game = null
    if (s.target === 'game') {
      if (!p.gameMode) return { ok: false, error: "Game mode isn't available on this PC. Use screen recording instead." }
      game = resolveGame()
      if (!game) return { ok: false, code: 'needGame', error: `Switch to your game, then press ${hotkeys.toggle || 'the record hotkey'} to start recording it.` }
    }
    const free = await freeBytes(recordingsDir())
    if (free < 2 * GB) return { ok: false, error: 'There is less than 2 GB of free disk space. Free up some space and try again.' }
    settings = s
    segIndex = 0
    recordedBytes = 0
    sessionDir = join(recordingsDir(), '_recording in progress', String(Date.now()))
    await mkdir(sessionDir, { recursive: true })
    const { display, rectDip, opts } = captureOptions(s, p)
    recordDisplay = display
    if (s.hideEditor) mainWin?.minimize()
    await showRecordingOverlays({
      display,
      rect: rectDip,
      game: s.target === 'game',
      gameIndicator: s.gameIndicator,
      keepAlive: opts.backend === 'wgc' && !opts.area.hwnd,
      hotkeys,
      drawAvailable: !(s.target === 'game' && p.backend === 'wgc')
    })
    sendBar({ state: 'starting' })
    startStats()
    return { ok: true, game: game ? { title: game.title, exe: game.exe, w: game.client.w, h: game.client.h } : null }
  })
  ipcMain.handle('rec:startVideo', async () => {
    let r = await startVideo()
    if (!r.ok && segIndex === 0 && currentProbe()?.cached) {
      // The saved setup stopped working (new driver, new hardware...): check again and retry once.
      forgetProbe()
      await probe(true)
      r = await startVideo()
    }
    return { ...r, segment: segIndex }
  })
  ipcMain.handle('rec:stopVideo', () => stopVideo())
  ipcMain.handle('rec:audioChunk', (_e, seg: number, kind: 'mic' | 'desk', data: ArrayBuffer) => {
    const p = join(sessionDir, `seg-${String(seg).padStart(3, '0')}-${kind}.webm`)
    const prev = writeQueues.get(p) || Promise.resolve()
    const next = prev.then(() => appendFile(p, Buffer.from(data)))
    writeQueues.set(p, next.catch(() => undefined))
    return next.then(() => p)
  })
  ipcMain.handle('rec:barState', (_e, state: unknown) => sendBar(state))
  ipcMain.handle('rec:end', () => {
    stopStats()
    closeRecordingOverlays()
    closeDraw()
    recordDisplay = null
    if (mainWin) {
      if (mainWin.isMinimized()) mainWin.restore()
      mainWin.show()
      mainWin.focus()
    }
  })
  ipcMain.handle('rec:finish', async (_e, segs: FinishSegment[]) => {
    const r = await finish(segs)
    settings = null
    game = null
    return r
  })
  ipcMain.handle('rec:openFolder', async () => {
    const d = recordingsDir()
    await mkdir(d, { recursive: true })
    await shell.openPath(d)
  })
}
