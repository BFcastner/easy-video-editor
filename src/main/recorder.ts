// Screen recorder (main process): finds screens and the best video encoder, runs FFmpeg to
// capture video, shows the on-screen REC sign / timer / area outline (hidden from the capture
// itself), and joins everything into the final MP4.
import { app, BrowserWindow, desktopCapturer, globalShortcut, ipcMain, screen, session, shell, type Display } from 'electron'
import { spawn, type ChildProcess } from 'child_process'
import { appendFile, mkdir, rm, writeFile } from 'fs/promises'
import { existsSync } from 'fs'
import { release } from 'os'
import { join } from 'path'
import { ffmpegPath, ffprobePath, run } from './ffmpeg'
import {
  ENCODER_LABEL,
  ENCODER_ORDER,
  StartEstimator,
  buildFinishPlan,
  concatListText,
  physicalArea,
  probeArgs,
  recordArgs,
  type Backend,
  type CaptureOptions,
  type EncoderId,
  type RecQuality,
  type RecordedSegment
} from './recordPlan'
import { cacheDir } from './media'

export interface RecDisplay {
  id: number
  label: string
  bounds: { x: number; y: number; width: number; height: number } // screen-independent pixels
  scaleFactor: number
  physW: number
  physH: number
  outputIdx: number | null // Desktop Duplication output, when known
  primary: boolean
}

export interface RecProbe {
  ok: boolean
  error?: string
  backend: Backend
  encoder: EncoderId
  encoderLabel: string
  gpu: boolean
  displays: RecDisplay[]
  hotkeys: { toggle: string; pause: string }
  overlayHidden: boolean // false on Windows versions that can't hide our widgets from capture
  platform: string
}

export interface RecSettings {
  displayId: number
  area: { x: number; y: number; w: number; h: number } | null // relative to the display, screen-independent pixels
  fps: 30 | 60
  quality: RecQuality
  drawMouse: boolean
  hideEditor: boolean
}

let mainWin: BrowserWindow | null = null
let probeResult: RecProbe | null = null
let probing: Promise<RecProbe> | null = null
let hotkeys = { toggle: '', pause: '' }

let sessionDir = ''
let settings: RecSettings | null = null
let proc: ChildProcess | null = null
let segIndex = 0
let stopping = false
let barWin: BrowserWindow | null = null
let outlineWin: BrowserWindow | null = null
let selectWins: BrowserWindow[] = []
let selectResolve: ((r: { displayId: number; rect: { x: number; y: number; w: number; h: number } } | null) => void) | null = null
const writeQueues = new Map<string, Promise<void>>()

const isWin = process.platform === 'win32'

function windowsBuild(): number {
  const parts = release().split('.')
  return Number(parts[2] || 0)
}

// ---------------------------------------------------------------- probing

async function ffmpegTry(args: string[], timeoutMs = 9000): Promise<{ ok: boolean; stdout: Buffer; stderr: string }> {
  return new Promise((resolve) => {
    const p = spawn(ffmpegPath, args, { windowsHide: true })
    const out: Buffer[] = []
    let err = ''
    const timer = setTimeout(() => p.kill(), timeoutMs)
    p.stdout.on('data', (d: Buffer) => out.push(d))
    p.stderr.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-6000)))
    p.on('error', () => {
      clearTimeout(timer)
      resolve({ ok: false, stdout: Buffer.alloc(0), stderr: err })
    })
    p.on('close', (code) => {
      clearTimeout(timer)
      resolve({ ok: code === 0, stdout: Buffer.concat(out), stderr: err })
    })
  })
}

const THUMB_W = 64
const THUMB_H = 36

function physSize(d: Display): { w: number; h: number } {
  return { w: Math.round(d.size.width * d.scaleFactor), h: Math.round(d.size.height * d.scaleFactor) }
}

/** Grey 64x36 thumbnail of a Desktop Duplication output, plus its size. */
async function ddaOutput(idx: number): Promise<{ w: number; h: number; thumb: Buffer } | null> {
  const r = await ffmpegTry([
    '-hide_banner', '-v', 'verbose',
    '-f', 'lavfi', '-i', `ddagrab=output_idx=${idx}:framerate=10:draw_mouse=0`,
    '-vf', `hwdownload,format=bgra,scale=${THUMB_W}:${THUMB_H},format=gray`,
    '-frames:v', '1', '-f', 'rawvideo', '-'
  ])
  const m = /Opened dxgi output \d+ with dimensions (\d+)x(\d+)/.exec(r.stderr)
  if (!m) return null
  return { w: Number(m[1]), h: Number(m[2]), thumb: r.stdout }
}

/** Match Electron's displays to Desktop Duplication outputs: by size, then by picture when sizes repeat. */
async function mapOutputs(displays: Display[]): Promise<Map<number, number>> {
  const outputs: { idx: number; w: number; h: number; thumb: Buffer }[] = []
  for (let i = 0; i < 8; i++) {
    const o = await ddaOutput(i)
    if (!o) break
    outputs.push({ idx: i, ...o })
  }
  const map = new Map<number, number>()
  if (!outputs.length) return map
  let thumbs: Map<number, Buffer> | null = null
  const used = new Set<number>()
  for (const d of displays) {
    const { w, h } = physSize(d)
    const cands = outputs.filter((o) => !used.has(o.idx) && Math.abs(o.w - w) <= 2 && Math.abs(o.h - h) <= 2)
    if (!cands.length) continue
    let pick = cands[0]
    const sameSize = outputs.filter((o) => Math.abs(o.w - w) <= 2 && Math.abs(o.h - h) <= 2)
    if (sameSize.length > 1) {
      if (!thumbs) {
        thumbs = new Map()
        try {
          const srcs = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: THUMB_W * 4, height: THUMB_H * 4 } })
          for (const s of srcs) {
            const bmp = s.thumbnail.resize({ width: THUMB_W, height: THUMB_H }).toBitmap()
            const g = Buffer.alloc(THUMB_W * THUMB_H)
            for (let i = 0; i < g.length; i++) g[i] = Math.round(0.114 * bmp[i * 4] + 0.587 * bmp[i * 4 + 1] + 0.299 * bmp[i * 4 + 2])
            thumbs.set(Number(s.display_id), g)
          }
        } catch {
          /* fall back to order */
        }
      }
      const mine = thumbs.get(d.id)
      if (mine) {
        let best = Infinity
        for (const c of cands) {
          if (c.thumb.length !== mine.length) continue
          let diff = 0
          for (let i = 0; i < mine.length; i++) diff += Math.abs(mine[i] - c.thumb[i])
          if (diff < best) {
            best = diff
            pick = c
          }
        }
      }
    }
    used.add(pick.idx)
    map.set(d.id, pick.idx)
  }
  return map
}

function listDisplays(map: Map<number, number>): RecDisplay[] {
  const primary = screen.getPrimaryDisplay().id
  const all = [...screen.getAllDisplays()].sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y)
  return all.map((d, i) => {
    const { w, h } = physSize(d)
    return {
      id: d.id,
      label: all.length > 1 ? `Screen ${i + 1}${d.id === primary ? ' (main)' : ''}` : 'Whole screen',
      bounds: d.bounds,
      scaleFactor: d.scaleFactor,
      physW: w,
      physH: h,
      outputIdx: map.has(d.id) ? map.get(d.id)! : null,
      primary: d.id === primary
    }
  })
}

async function doProbe(): Promise<RecProbe> {
  const base = {
    hotkeys,
    platform: process.platform,
    overlayHidden: isWin ? windowsBuild() >= 19041 : process.platform !== 'darwin'
  }
  if (process.platform === 'darwin') {
    return {
      ...base, ok: false, backend: 'test', encoder: 'x264', encoderLabel: '', gpu: false, displays: listDisplays(new Map()),
      error: 'Screen recording is coming to the Mac version later. For now it works on Windows.'
    }
  }
  if (process.platform === 'linux') {
    const disp = process.env.DISPLAY
    const backend: Backend = disp && !process.env.EVE_REC_TEST ? 'x11grab' : 'test'
    return { ...base, ok: true, backend, encoder: 'x264', encoderLabel: ENCODER_LABEL.x264, gpu: false, displays: listDisplays(new Map()) }
  }

  // Windows
  const displays = screen.getAllDisplays()
  const map = await mapOutputs(displays)
  const recDisplays = listDisplays(map)
  // Prefer Desktop Duplication (GPU); fall back to the older GDI capture if it doesn't work here.
  const backends: Backend[] = map.size ? ['ddagrab', 'gdigrab'] : ['gdigrab']
  const firstOut = recDisplays.find((d) => d.outputIdx !== null)
  for (const backend of backends) {
    for (const enc of ENCODER_ORDER) {
      if (backend === 'gdigrab' && (enc === 'amf' || enc === 'qsv')) continue // need GPU frames
      const opts: CaptureOptions = {
        backend,
        area: { outputIdx: firstOut?.outputIdx ?? 0, x: 0, y: 0, w: 640, h: 360 },
        fps: 30,
        quality: 'medium',
        encoder: enc,
        drawMouse: false
      }
      if (backend === 'gdigrab') {
        const r = screen.dipToScreenRect(null, screen.getPrimaryDisplay().bounds)
        opts.area.x = r.x
        opts.area.y = r.y
      }
      const r = await ffmpegTry(probeArgs(opts), 12000)
      if (r.ok) {
        const displays = backend === 'ddagrab' ? recDisplays : listDisplays(new Map())
        return { ...base, ok: true, backend, encoder: enc, encoderLabel: ENCODER_LABEL[enc], gpu: enc !== 'x264', displays }
      }
      console.log(`[recorder] ${backend} + ${enc} unavailable: ${r.stderr.trim().split('\n').slice(-2).join(' | ')}`)
    }
  }
  const backend: Backend = 'gdigrab'
  return {
    ...base, ok: false, backend, encoder: 'x264', encoderLabel: '', gpu: false, displays: recDisplays,
    error: "Couldn't start screen capture on this computer."
  }
}

function probe(force = false): Promise<RecProbe> {
  if (force) {
    probeResult = null
    probing = null
  }
  if (probeResult) return Promise.resolve({ ...probeResult, displays: refreshDisplays(probeResult) })
  if (!probing) {
    probing = doProbe()
      .then((r) => {
        probeResult = r
        return r
      })
      .finally(() => (probing = null))
  }
  return probing
}

/** Screens may have been added/removed since probing: keep known output numbers, re-probe if the set changed. */
function refreshDisplays(p: RecProbe): RecDisplay[] {
  const map = new Map<number, number>()
  for (const d of p.displays) if (d.outputIdx !== null) map.set(d.id, d.outputIdx)
  const now = listDisplays(map)
  const same = now.length === p.displays.length && now.every((d) => p.displays.some((o) => o.id === d.id && o.physW === d.physW && o.physH === d.physH))
  if (!same) {
    probeResult = null
    void probe()
  }
  return now
}

// ---------------------------------------------------------------- overlay windows

function overlayUrl(win: BrowserWindow, mode: string): void {
  const dev = process.env['ELECTRON_RENDERER_URL']
  if (dev) void win.loadURL(`${dev}/overlay.html?mode=${mode}`)
  else void win.loadFile(join(__dirname, '../renderer/overlay.html'), { query: { mode } })
}

function makeOverlay(bounds: Electron.Rectangle, mode: 'bar' | 'outline' | 'select'): BrowserWindow {
  const w = new BrowserWindow({
    ...bounds,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    movable: mode === 'bar',
    focusable: mode !== 'outline',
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
  w.setContentProtection(true)
  w.setAlwaysOnTop(true, 'screen-saver')
  w.setVisibleOnAllWorkspaces(true)
  if (mode === 'outline') w.setIgnoreMouseEvents(true)
  w.setBounds(bounds)
  overlayUrl(w, mode)
  return w
}

function shown(w: BrowserWindow, focus = false): Promise<void> {
  return new Promise((resolve) => {
    const go = (): void => {
      if (focus) w.show()
      else w.showInactive()
      resolve()
    }
    if (w.webContents.isLoading()) w.once('ready-to-show', go)
    else go()
  })
}

function displayById(id: number): Display {
  return screen.getAllDisplays().find((d) => d.id === id) || screen.getPrimaryDisplay()
}

/** Absolute (screen-independent) rectangle being recorded. */
function recordRect(s: RecSettings): Electron.Rectangle {
  const d = displayById(s.displayId)
  if (!s.area) return { ...d.bounds }
  return { x: d.bounds.x + s.area.x, y: d.bounds.y + s.area.y, width: s.area.w, height: s.area.h }
}

const BAR_W = 236
const BAR_H = 44

async function showOverlays(s: RecSettings): Promise<void> {
  closeOverlays()
  const d = displayById(s.displayId)
  const r = recordRect(s)
  const pad = 5
  const outlineBounds = s.area
    ? { x: r.x - pad, y: r.y - pad, width: r.width + pad * 2, height: r.height + pad * 2 }
    : { ...d.bounds }
  outlineWin = makeOverlay(outlineBounds, 'outline')
  void outlineWin.webContents.once('did-finish-load', () => outlineWin?.webContents.send('overlay:init', { full: !s.area }))

  // Put the REC panel just outside the recorded area when there's room; otherwise top-centre inside it.
  const wa = d.workArea
  let bx = Math.round(r.x + r.width / 2 - BAR_W / 2)
  let by: number
  if (s.area && r.y - pad - BAR_H - 6 >= wa.y) by = r.y - pad - BAR_H - 6
  else if (s.area && r.y + r.height + pad + BAR_H + 6 <= wa.y + wa.height) by = r.y + r.height + pad + 6
  else by = Math.max(wa.y + 10, r.y + 12)
  bx = Math.max(wa.x + 4, Math.min(bx, wa.x + wa.width - BAR_W - 4))
  barWin = makeOverlay({ x: bx, y: by, width: BAR_W, height: BAR_H }, 'bar')
  barWin.webContents.once('did-finish-load', () => barWin?.webContents.send('overlay:hotkeys', hotkeys))
  await Promise.all([shown(outlineWin), shown(barWin)])
  // Capture exclusion applies from the next screen refresh: give it a moment.
  await new Promise((res) => setTimeout(res, 350))
}

function closeOverlays(): void {
  for (const w of [barWin, outlineWin]) if (w && !w.isDestroyed()) w.destroy()
  barWin = null
  outlineWin = null
}

function sendBar(state: unknown): void {
  if (barWin && !barWin.isDestroyed()) barWin.webContents.send('overlay:state', state)
}

/** Full-screen "drag to choose an area" layer on every screen. */
function selectArea(): Promise<{ displayId: number; rect: { x: number; y: number; w: number; h: number } } | null> {
  closeSelectors(null)
  return new Promise((resolve) => {
    selectResolve = resolve
    for (const d of screen.getAllDisplays()) {
      const w = makeOverlay({ ...d.bounds }, 'select')
      w.webContents.once('did-finish-load', () => w.webContents.send('overlay:init', { displayId: d.id, width: d.bounds.width, height: d.bounds.height }))
      ;(w as BrowserWindow & { displayId?: number }).displayId = d.id
      selectWins.push(w)
      void shown(w, true).then(() => {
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

// ---------------------------------------------------------------- capture

function captureOptions(s: RecSettings, p: RecProbe): CaptureOptions {
  const d = displayById(s.displayId)
  const info = p.displays.find((x) => x.id === d.id)
  const { w: pw, h: ph } = physSize(d)
  const rel = physicalArea(s.area || { x: 0, y: 0, w: d.size.width, h: d.size.height }, d.scaleFactor, pw, ph)
  let backend = p.backend
  let outputIdx = info?.outputIdx ?? 0
  let { x, y } = rel
  if (backend === 'ddagrab' && (info?.outputIdx ?? null) === null) backend = 'gdigrab'
  if (backend === 'gdigrab') {
    const abs = isWin ? screen.dipToScreenRect(null, d.bounds) : d.bounds
    x += abs.x
    y += abs.y
    outputIdx = 0
  } else if (backend === 'x11grab' || backend === 'test') {
    x += d.bounds.x
    y += d.bounds.y
  }
  let encoder = p.encoder
  // The direct GPU paths need Desktop Duplication frames; others use the copy-to-memory variants.
  if (backend !== 'ddagrab' && encoder === 'qsv') encoder = 'qsv-sw'
  if (backend !== 'ddagrab' && encoder === 'amf') encoder = 'amf-sw'
  return { backend, area: { outputIdx, x, y, w: rel.w, h: rel.h }, fps: s.fps, quality: s.quality, encoder, drawMouse: s.drawMouse, x11Display: process.env.DISPLAY }
}

function startVideo(): Promise<{ ok: boolean; startWall?: number; error?: string; width?: number; height?: number }> {
  if (!settings || !probeResult) return Promise.resolve({ ok: false, error: 'Recorder is not ready' })
  const opts = captureOptions(settings, probeResult)
  const out = join(sessionDir, `seg-${String(segIndex).padStart(3, '0')}.mkv`)
  const args = recordArgs(opts, out)
  console.log('[recorder] ffmpeg', args.join(' '))
  const p = spawn(ffmpegPath, args, { windowsHide: true })
  proc = p
  stopping = false
  const est = new StartEstimator()
  let err = ''
  let resolved = false
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (resolved) return
      resolved = true
      p.kill()
      resolve({ ok: false, error: 'Screen capture did not start in time.' })
    }, 15000)
    let buf = ''
    p.stdout.on('data', (d: Buffer) => {
      const now = Date.now()
      buf += d.toString()
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        const m = /^out_time_us=(\d+)/.exec(line)
        if (m) est.report(now, Number(m[1]))
      }
      if (!resolved && est.ready) {
        resolved = true
        clearTimeout(timer)
        resolve({ ok: true, startWall: est.best, width: opts.area.w, height: opts.area.h })
      }
    })
    p.stderr.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-4000)))
    p.on('close', (code) => {
      clearTimeout(timer)
      const wasCurrent = proc === p
      if (wasCurrent) proc = null
      ;(p as ChildProcess & { startWall?: number }).startWall = est.best
      if (!resolved) {
        resolved = true
        resolve({ ok: false, error: friendlyError(err) || `Screen capture stopped (${code})` })
        return
      }
      if (wasCurrent && !stopping) {
        // FFmpeg quit by itself mid-recording (screen mode change, secure desktop, disk full...).
        const segment = segIndex
        segIndex++
        mainWin?.webContents.send('rec:videoStopped', { error: friendlyError(err), path: out, segment })
      }
    })
    p.on('error', (e) => {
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
  return err.trim().split('\n').slice(-2).join(' ').slice(0, 300)
}

function stopVideo(): Promise<{ path: string } | null> {
  const p = proc
  if (!p) return Promise.resolve(null)
  stopping = true
  const out = join(sessionDir, `seg-${String(segIndex).padStart(3, '0')}.mkv`)
  segIndex++
  return new Promise((resolve) => {
    const kill = setTimeout(() => p.kill(), 8000)
    p.once('close', () => {
      clearTimeout(kill)
      resolve({ path: out })
    })
    try {
      p.stdin?.write('q')
    } catch {
      p.kill()
    }
  })
}

async function durationOf(path: string): Promise<number> {
  try {
    const { stdout } = await run(ffprobePath, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', path])
    const d = parseFloat(stdout.toString())
    return isFinite(d) ? d : 0
  } catch {
    return 0
  }
}

function stamp(): string {
  const d = new Date()
  const z = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}-${z(d.getMinutes())}-${z(d.getSeconds())}`
}

export function recordingsDir(): string {
  return join(app.getPath('videos'), 'Easy Video Editor Recordings')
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
  const usable: RecordedSegment[] = []
  for (const s of segs) {
    if (!existsSync(s.video)) continue
    let duration = await durationOf(s.video)
    if (!duration) duration = s.wallDuration
    if (duration < 0.05) continue
    usable.push({
      video: s.video,
      duration,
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
  const plan = buildFinishPlan(usable, list, out)
  try {
    await run(ffmpegPath, plan.args)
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
    const p = join(tracksDir, `${name} - ${kind === 'mic' ? 'Microphone' : 'Desktop sound'}.m4a`)
    try {
      await run(ffmpegPath, ['-hide_banner', '-y', '-loglevel', 'error', '-i', out, '-map', `0:a:${i}`, '-c', 'copy', '-movflags', '+faststart', p])
      result[kind] = p
    } catch {
      /* the MP4 still has every track */
    }
  }
  void rm(sessionDir, { recursive: true, force: true }).catch(() => undefined)
  return result
}

// ---------------------------------------------------------------- hotkeys

/** Run the app window's hotkey handler as a user action (needed to open desktop sound capture). */
function hotkey(what: 'toggle' | 'pause' | 'stop'): void {
  if (!mainWin || mainWin.isDestroyed()) return
  mainWin.webContents.executeJavaScript(`window.__recHotkey && window.__recHotkey(${JSON.stringify(what)})`, true).catch(() => {
    mainWin?.webContents.send('rec:hotkey', what)
  })
}

function registerHotkeys(): void {
  const send = (what: 'toggle' | 'pause') => (): void => hotkey(what)
  // Windows reserves plain F12 on some PCs, so fall back to F9 if it can't be taken.
  for (const [toggle, pause] of [
    ['F12', 'Shift+F12'],
    ['F9', 'Shift+F9']
  ]) {
    try {
      if (globalShortcut.register(toggle, send('toggle'))) {
        const okPause = globalShortcut.register(pause, send('pause'))
        hotkeys = { toggle, pause: okPause ? pause : '' }
        return
      }
    } catch {
      /* try the next pair */
    }
  }
  hotkeys = { toggle: '', pause: '' }
}

// ---------------------------------------------------------------- wiring

export function setupRecorder(win: BrowserWindow): void {
  mainWin = win
  registerHotkeys()
  app.on('will-quit', () => {
    globalShortcut.unregisterAll()
    proc?.kill()
  })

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

  ipcMain.handle('rec:probe', (_e, force?: boolean) => probe(!!force))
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
  ipcMain.on('overlay:selected', (e, rect: { x: number; y: number; w: number; h: number } | null) => {
    const w = BrowserWindow.fromWebContents(e.sender) as (BrowserWindow & { displayId?: number }) | null
    closeSelectors(rect && w?.displayId !== undefined ? { displayId: w.displayId, rect } : null)
  })

  ipcMain.handle('rec:begin', async (_e, s: RecSettings) => {
    const p = await probe()
    if (!p.ok) return { ok: false, error: p.error }
    settings = s
    segIndex = 0
    sessionDir = join(cacheDir(), 'recording', String(Date.now()))
    await mkdir(sessionDir, { recursive: true })
    if (s.hideEditor) mainWin?.minimize()
    await showOverlays(s)
    sendBar({ state: 'starting' })
    return { ok: true }
  })
  ipcMain.handle('rec:startVideo', async () => {
    const r = await startVideo()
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
    closeOverlays()
    if (mainWin) {
      if (mainWin.isMinimized()) mainWin.restore()
      mainWin.show()
      mainWin.focus()
    }
  })
  ipcMain.handle('rec:finish', (_e, segs: FinishSegment[]) => finish(segs))
  ipcMain.handle('rec:openFolder', async () => {
    const d = recordingsDir()
    await mkdir(d, { recursive: true })
    await shell.openPath(d)
  })
  ipcMain.on('overlay:action', (_e, what: 'pause' | 'stop') => hotkey(what === 'stop' ? 'stop' : 'pause'))
}
