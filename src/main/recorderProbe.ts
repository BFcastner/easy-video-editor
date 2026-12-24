// Finding the best way to record on this PC: capture method + video encoder.
// The answer is saved, so it is only worked out once per computer (again only if the graphics
// card or its driver changes, if the saved choice stops working, or when asked to re-check).
import { app, desktopCapturer, screen, type Display } from 'electron'
import { spawn } from 'child_process'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { release } from 'os'
import { join } from 'path'
import { ffmpegPath } from './ffmpeg'
import { ENCODER_LABEL, ENCODER_ORDER, probeArgs, type Backend, type CaptureOptions, type EncoderId } from './recordPlan'
import { monitorAt, win32Available } from './win32'

export interface RecDisplay {
  id: number
  label: string
  bounds: { x: number; y: number; width: number; height: number } // screen-independent pixels
  scaleFactor: number
  physW: number
  physH: number
  refresh: number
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
  smoothCapture: boolean // Windows Graphics Capture (exact frame timing)
  gameMode: boolean // can record a single game window
  driverTip?: string
  displays: RecDisplay[]
  hotkeys: { toggle: string; pause: string; draw: string }
  overlayHidden: boolean
  platform: string
  cached: boolean
  checkedAt: number
}

const isWin = process.platform === 'win32'

export function windowsBuild(): number {
  return isWin ? Number(release().split('.')[2] || 0) : 0
}

/** The newer FFmpeg (with Windows Graphics Capture) shipped next to the app on Windows. */
export function recFfmpegPath(): string | null {
  if (!isWin) return null
  const candidates = [
    join(process.resourcesPath || '', 'ffmpeg-rec', 'ffmpeg.exe'),
    join(app.getAppPath(), 'vendor', 'ffmpeg-rec', 'ffmpeg.exe'),
    join(app.getAppPath(), '..', 'vendor', 'ffmpeg-rec', 'ffmpeg.exe')
  ]
  return candidates.find((p) => existsSync(p)) || null
}

/** Which FFmpeg runs a capture method. */
export function binaryFor(backend: Backend): string {
  return backend === 'wgc' ? recFfmpegPath() || ffmpegPath : ffmpegPath
}

export function ffmpegTry(bin: string, args: string[], timeoutMs = 9000): Promise<{ ok: boolean; stdout: Buffer; stderr: string }> {
  return new Promise((resolve) => {
    const p = spawn(bin, args, { windowsHide: true })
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

// ---------------------------------------------------------------- displays

export function physSize(d: Display): { w: number; h: number } {
  return { w: Math.round(d.size.width * d.scaleFactor), h: Math.round(d.size.height * d.scaleFactor) }
}

/** Physical-pixel rectangle of a display on the virtual desktop. */
export function physBounds(d: Display): { x: number; y: number; w: number; h: number } {
  if (isWin) {
    const r = screen.dipToScreenRect(null, d.bounds)
    return { x: r.x, y: r.y, w: r.width, h: r.height }
  }
  return { x: d.bounds.x, y: d.bounds.y, w: d.bounds.width, h: d.bounds.height }
}

export function hmonitorFor(d: Display): number {
  const b = physBounds(d)
  return monitorAt(b.x + b.w / 2, b.y + b.h / 2)
}

export function listDisplays(map: Map<number, number>): RecDisplay[] {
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
      refresh: Math.round(d.displayFrequency || 60),
      outputIdx: map.has(d.id) ? map.get(d.id)! : null,
      primary: d.id === primary
    }
  })
}

const displaySignature = (): string =>
  screen
    .getAllDisplays()
    .map((d) => `${d.id}:${physSize(d).w}x${physSize(d).h}`)
    .sort()
    .join('|')

const THUMB_W = 64
const THUMB_H = 36

/** Grey 64x36 thumbnail of a Desktop Duplication output, plus its size. */
async function ddaOutput(idx: number): Promise<{ w: number; h: number; thumb: Buffer } | null> {
  const r = await ffmpegTry(ffmpegPath, [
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
    if (outputs.filter((o) => Math.abs(o.w - w) <= 2 && Math.abs(o.h - h) <= 2).length > 1) {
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

// ---------------------------------------------------------------- cache

interface CacheFile {
  key: string
  backend: Backend
  encoder: EncoderId
  driverTip?: string
  checkedAt: number
  ddaMap?: { sig: string; map: [number, number][] }
  bench?: Record<string, unknown>
}

const cachePath = (): string => join(app.getPath('userData'), 'recorder-setup.json')

/** Identifies this PC's graphics setup: changes when the card or its driver changes. */
async function machineKey(): Promise<string> {
  let gpu = ''
  try {
    const info = (await app.getGPUInfo('basic')) as { gpuDevice?: Array<Record<string, unknown>> }
    gpu = JSON.stringify((info.gpuDevice || []).map((g) => [g.vendorId, g.deviceId, g.driverVersion, g.active]))
  } catch {
    /* ignore */
  }
  return JSON.stringify({ gpu, win: release(), app: app.getVersion().split('.').slice(0, 2).join('.'), rec: !!recFfmpegPath(), v: 3 })
}

export function readCache(): CacheFile | null {
  try {
    return JSON.parse(readFileSync(cachePath(), 'utf8')) as CacheFile
  } catch {
    return null
  }
}

export function writeCache(patch: Partial<CacheFile>): void {
  try {
    const cur = readCache() || ({} as CacheFile)
    writeFileSync(cachePath(), JSON.stringify({ ...cur, ...patch }, null, 1))
  } catch {
    /* ignore */
  }
}

export function clearCache(): void {
  writeCache({ key: '' })
}

// ---------------------------------------------------------------- probing

let hotkeys = { toggle: '', pause: '', draw: '' }
export const setProbeHotkeys = (h: typeof hotkeys): void => {
  hotkeys = h
}

function baseInfo(): Pick<RecProbe, 'hotkeys' | 'platform' | 'overlayHidden'> {
  return { hotkeys, platform: process.platform, overlayHidden: isWin ? windowsBuild() >= 19041 : process.platform !== 'darwin' }
}

function testOptions(backend: Backend, enc: EncoderId, map: Map<number, number>): CaptureOptions {
  const p = screen.getPrimaryDisplay()
  const pb = physBounds(p)
  const o: CaptureOptions = {
    backend,
    area: { outputIdx: map.get(p.id) ?? 0, x: 0, y: 0, w: 640, h: 360, monW: pb.w, monH: pb.h, hmonitor: hmonitorFor(p) || undefined, monitorIdx: 0 },
    fps: 30,
    quality: 'medium',
    encoder: enc,
    drawMouse: false
  }
  if (backend === 'gdigrab') {
    o.area.x = pb.x
    o.area.y = pb.y
  }
  return o
}

/** Try capture methods and encoders, best first, and keep the first that works. */
async function fullProbe(): Promise<Omit<RecProbe, 'displays' | 'cached' | 'checkedAt' | keyof ReturnType<typeof baseInfo>> & { map: Map<number, number> }> {
  const displays = screen.getAllDisplays()
  const canWgc = !!recFfmpegPath() && windowsBuild() >= 19041
  let map = new Map<number, number>()
  let mapped = false
  let driverTip: string | undefined
  for (const enc of ENCODER_ORDER) {
    const backends: Backend[] = []
    if (canWgc) backends.push('wgc')
    backends.push('ddagrab')
    if (enc === 'x264' || enc.endsWith('-sw') || enc === 'nvenc') backends.push('gdigrab')
    for (const backend of backends) {
      if (backend === 'gdigrab' && (enc === 'amf' || enc === 'qsv')) continue
      if (backend === 'ddagrab' && !mapped) {
        map = await mapOutputs(displays)
        mapped = true
        if (!map.size) continue
      }
      if (backend === 'ddagrab' && !map.size) continue
      const r = await ffmpegTry(binaryFor(backend), probeArgs(testOptions(backend, enc, map)), 15000)
      if (r.ok) {
        return { ok: true, backend, encoder: enc, encoderLabel: ENCODER_LABEL[enc], gpu: enc !== 'x264', smoothCapture: backend === 'wgc', gameMode: backend === 'wgc' || backend === 'ddagrab', driverTip, map }
      }
      const tail = r.stderr.trim().split('\n').slice(-3).join(' | ')
      console.log(`[recorder] ${backend} + ${enc} unavailable: ${tail}`)
      if (enc === 'nvenc' && backend === 'wgc' && /minimum required Nvidia driver/i.test(r.stderr)) {
        driverTip = 'Update your NVIDIA graphics driver (GeForce Experience or nvidia.com) for the smoothest recording.'
      }
    }
  }
  return { ok: false, backend: 'gdigrab', encoder: 'x264', encoderLabel: '', gpu: false, smoothCapture: false, gameMode: false, map, error: "Couldn't start screen capture on this computer." }
}

let current: RecProbe | null = null
let running: Promise<RecProbe> | null = null

export function currentProbe(): RecProbe | null {
  return current
}

async function doProbe(force: boolean): Promise<RecProbe> {
  if (process.platform === 'darwin') {
    return {
      ...baseInfo(), ok: false, backend: 'test', encoder: 'x264', encoderLabel: '', gpu: false, smoothCapture: false, gameMode: false,
      displays: listDisplays(new Map()), cached: false, checkedAt: Date.now(),
      error: 'Screen recording is coming to the Mac version later. For now it works on Windows.'
    }
  }
  if (process.platform === 'linux') {
    const backend: Backend = process.env.DISPLAY && !process.env.EVE_REC_TEST ? 'x11grab' : 'test'
    return {
      ...baseInfo(), ok: true, backend, encoder: 'x264', encoderLabel: ENCODER_LABEL.x264, gpu: false, smoothCapture: false,
      gameMode: false, displays: listDisplays(new Map()), cached: false, checkedAt: Date.now()
    }
  }
  const key = await machineKey()
  const cache = readCache()
  if (!force && cache && cache.key === key && cache.backend && cache.encoder) {
    // Saved answer for this PC. Desktop Duplication also needs screen numbers, re-matched only if screens changed.
    let map = new Map<number, number>()
    if (cache.backend === 'ddagrab') {
      const sig = displaySignature()
      if (cache.ddaMap?.sig === sig) map = new Map(cache.ddaMap.map)
      else {
        map = await mapOutputs(screen.getAllDisplays())
        writeCache({ ddaMap: { sig, map: [...map] } })
      }
    }
    return {
      ...baseInfo(), ok: true, backend: cache.backend, encoder: cache.encoder, encoderLabel: ENCODER_LABEL[cache.encoder], gpu: cache.encoder !== 'x264',
      smoothCapture: cache.backend === 'wgc', gameMode: cache.backend === 'wgc' || cache.backend === 'ddagrab', driverTip: cache.driverTip,
      displays: listDisplays(map), cached: true, checkedAt: cache.checkedAt
    }
  }
  const r = await fullProbe()
  const { map, ...rest } = r
  if (r.ok) {
    writeCache({ key, backend: r.backend, encoder: r.encoder, driverTip: r.driverTip, checkedAt: Date.now(), ddaMap: { sig: displaySignature(), map: [...map] }, bench: undefined })
  }
  return { ...baseInfo(), ...rest, displays: listDisplays(map), cached: false, checkedAt: Date.now() }
}

/** The saved (or freshly worked out) recording setup. */
export function probe(force = false): Promise<RecProbe> {
  if (!force && current) {
    current = { ...current, ...baseInfo(), displays: refreshDisplays(current) }
    return Promise.resolve(current)
  }
  if (!running) {
    running = doProbe(force)
      .then((r) => {
        current = r
        return r
      })
      .finally(() => (running = null))
  }
  return running
}

/** Screens may have changed since probing: keep known output numbers, re-match if the set changed. */
function refreshDisplays(p: RecProbe): RecDisplay[] {
  const map = new Map<number, number>()
  for (const d of p.displays) if (d.outputIdx !== null) map.set(d.id, d.outputIdx)
  const now = listDisplays(map)
  const same = now.length === p.displays.length && now.every((d) => p.displays.some((o) => o.id === d.id && o.physW === d.physW && o.physH === d.physH))
  if (!same && p.backend === 'ddagrab') {
    current = null
    void probe()
  }
  return now
}

export function forgetProbe(): void {
  current = null
  clearCache()
}

export { win32Available }
