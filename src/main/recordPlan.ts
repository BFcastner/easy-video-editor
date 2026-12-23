// Pure helpers that build FFmpeg arguments for screen recording. No Electron imports, so the
// test suite can exercise them directly.

/**
 * How the screen is grabbed.
 * - wgc: Windows Graphics Capture (newer FFmpeg). Smooth, exact frame times; can capture one game window.
 * - ddagrab: Desktop Duplication (GPU). Fallback for older graphics drivers.
 * - gdigrab: old GDI capture, last resort on Windows.
 * - x11grab / test: Linux (development and automated tests).
 */
export type Backend = 'wgc' | 'ddagrab' | 'gdigrab' | 'x11grab' | 'test'

/** Video encoders we try, fastest/lightest first. The "-sw" variants copy frames to normal memory first. */
export type EncoderId = 'nvenc' | 'amf' | 'amf-sw' | 'qsv' | 'qsv-sw' | 'x264'

export type RecQuality = 'high' | 'medium' | 'small'

export const ENCODER_ORDER: EncoderId[] = ['nvenc', 'amf', 'amf-sw', 'qsv', 'qsv-sw', 'x264']

export const ENCODER_LABEL: Record<EncoderId, string> = {
  nvenc: 'NVIDIA graphics card',
  amf: 'AMD graphics card',
  'amf-sw': 'AMD graphics card',
  qsv: 'Intel graphics',
  'qsv-sw': 'Intel graphics',
  x264: 'Processor (no graphics card encoder found)'
}

/**
 * Area to capture, in physical pixels.
 * - wgc: x/y relative to the monitor (monW x monH), or the whole window when hwnd is set.
 * - ddagrab: x/y relative to the Desktop Duplication output.
 * - others: absolute screen position.
 */
export interface CaptureArea {
  outputIdx: number
  x: number
  y: number
  w: number
  h: number
  monW?: number
  monH?: number
  hmonitor?: number
  monitorIdx?: number
  hwnd?: number // wgc: capture this window (game mode)
}

export interface CaptureOptions {
  backend: Backend
  area: CaptureArea
  fps: number
  quality: RecQuality
  encoder: EncoderId
  drawMouse: boolean
  x11Display?: string // e.g. ":99" (Linux testing only)
}

export const even = (n: number): number => Math.max(2, Math.floor(n / 2) * 2)

/** Pixels per second; used to pick faster encoder settings for 1440p60 / 4K60. */
export const pixelRate = (o: CaptureOptions): number => even(o.area.w) * even(o.area.h) * o.fps
const HEAVY = 2560 * 1440 * 50 // above this (e.g. 1440p60, 4K30, 4K60) use the fast settings

/** Capture source as a filter (wgc / ddagrab), or input arguments (devices). */
function captureSource(o: CaptureOptions): { filter?: string; input?: string[] } {
  const w = even(o.area.w)
  const h = even(o.area.h)
  const x = Math.max(0, Math.round(o.area.x))
  const y = Math.max(0, Math.round(o.area.y))
  switch (o.backend) {
    case 'wgc': {
      const opts = [`max_framerate=${o.fps}`, `capture_cursor=${o.drawMouse ? 1 : 0}`, 'display_border=0', 'capture_border=0']
      if (o.area.hwnd) {
        // Game mode: one window. Keep the size fixed even if the game changes resolution.
        opts.unshift(`hwnd=${o.area.hwnd}`)
        opts.push(`width=${w}`, `height=${h}`, 'resize_mode=scale_aspect')
      } else {
        opts.unshift(o.area.hmonitor ? `hmonitor=${o.area.hmonitor}` : `monitor_idx=${o.area.monitorIdx ?? 0}`)
        const mw = o.area.monW ?? w
        const mh = o.area.monH ?? h
        const r = Math.max(0, mw - x - w)
        const b = Math.max(0, mh - y - h)
        if (x || y || r || b) opts.push(`crop_left=${x}`, `crop_top=${y}`, `crop_right=${r}`, `crop_bottom=${b}`)
        opts.push(`width=${w}`, `height=${h}`)
      }
      // WGC only sends frames when something changes; fps makes it a steady frame rate.
      return { filter: `gfxcapture=${opts.join(':')},fps=${o.fps}` }
    }
    case 'ddagrab':
      return {
        filter: `ddagrab=output_idx=${o.area.outputIdx}:framerate=${o.fps}:draw_mouse=${o.drawMouse ? 1 : 0}:video_size=${w}x${h}:offset_x=${x}:offset_y=${y}`
      }
    case 'gdigrab':
      return {
        input: [
          '-f', 'gdigrab', '-framerate', String(o.fps), '-draw_mouse', o.drawMouse ? '1' : '0',
          '-offset_x', String(Math.round(o.area.x)), '-offset_y', String(Math.round(o.area.y)), '-video_size', `${w}x${h}`,
          '-thread_queue_size', '512', '-i', 'desktop'
        ]
      }
    case 'x11grab':
      return {
        input: [
          '-f', 'x11grab', '-framerate', String(o.fps), '-draw_mouse', o.drawMouse ? '1' : '0',
          '-video_size', `${w}x${h}`, '-thread_queue_size', '512', '-i', `${o.x11Display || ':0'}+${x},${y}`
        ]
      }
    case 'test':
      return { input: ['-re', '-f', 'lavfi', '-i', `testsrc2=s=${w}x${h}:r=${o.fps}`] }
  }
}

/** For tests and logs: the capture part of the command. */
export function captureInput(o: CaptureOptions): string[] {
  const s = captureSource(o)
  return s.filter ? ['-filter_complex', s.filter] : s.input!
}

const QP: Record<RecQuality, number> = { high: 18, medium: 23, small: 28 }

/**
 * Filters + encoder arguments. `hwInput` = frames arrive as GPU (D3D11) textures (wgc / ddagrab).
 * `heavy` = high resolution and frame rate: use the encoder's faster settings so it keeps up.
 */
export function encodeParts(enc: EncoderId, quality: RecQuality, fps: number, hwInput: boolean, heavy = false): { filters: string[]; args: string[] } {
  const q = QP[quality]
  const gop = String(Math.round(fps * 2))
  const toSw = hwInput ? ['hwdownload', 'format=bgra'] : []
  const sw709 = (pix: string): string[] => [...toSw, 'scale=out_color_matrix=bt709:out_range=tv', `format=${pix}`]
  const tags709 = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv']
  switch (enc) {
    case 'nvenc':
      return {
        filters: hwInput ? [] : sw709('yuv420p'),
        args: [
          ...(hwInput ? [] : tags709),
          '-c:v', 'h264_nvenc', '-preset', heavy ? 'p2' : 'p4', '-tune', 'hq', '-rc', 'vbr', '-cq', String(q + 1), '-b:v', '0',
          '-rc-lookahead', '0', '-bf', heavy ? '0' : '2', '-profile:v', 'high', '-g', gop
        ]
      }
    case 'amf':
    case 'amf-sw':
      return {
        filters: enc === 'amf' && hwInput ? [] : sw709('nv12'),
        args: [
          ...(enc === 'amf' && hwInput ? [] : tags709),
          '-c:v', 'h264_amf', '-usage', 'transcoding', '-quality', heavy ? 'speed' : 'balanced', '-rc', 'cqp',
          '-qp_i', String(q), '-qp_p', String(q + 2), '-qp_b', String(q + 4), '-g', gop
        ]
      }
    case 'qsv':
      return {
        filters: hwInput ? ['hwmap=derive_device=qsv', 'format=qsv', 'vpp_qsv=format=nv12'] : sw709('nv12'),
        args: [...(hwInput ? [] : tags709), '-c:v', 'h264_qsv', '-preset', heavy ? 'veryfast' : 'faster', '-global_quality', String(q + 2), '-look_ahead', '0', '-g', gop]
      }
    case 'qsv-sw':
      return {
        filters: sw709('nv12'),
        args: [...tags709, '-c:v', 'h264_qsv', '-preset', heavy ? 'veryfast' : 'faster', '-global_quality', String(q + 2), '-look_ahead', '0', '-g', gop]
      }
    case 'x264':
      return {
        filters: sw709('yuv420p'),
        args: [...tags709, '-c:v', 'libx264', '-preset', heavy ? 'ultrafast' : fps > 30 ? 'superfast' : 'veryfast', '-crf', String(q + 1), '-g', gop]
      }
  }
}

/** Backwards-compatible flat form (filters as -vf). */
export function encodeArgs(enc: EncoderId, quality: RecQuality, fps: number, hwInput: boolean, heavy = false): string[] {
  const p = encodeParts(enc, quality, fps, hwInput, heavy)
  return [...(p.filters.length ? ['-vf', p.filters.join(',')] : []), ...p.args]
}

const isHw = (b: Backend): boolean => b === 'wgc' || b === 'ddagrab'

/** Capture + encode part shared by recording, probing and the speed test. */
function captureEncode(o: CaptureOptions): string[] {
  const src = captureSource(o)
  const enc = encodeParts(o.encoder, o.quality, o.fps, isHw(o.backend), pixelRate(o) > HEAVY)
  if (src.filter) {
    const chain = [src.filter, ...enc.filters].join(',')
    return ['-filter_complex', `${chain}[v]`, '-map', '[v]', ...enc.args]
  }
  return [...src.input!, ...(enc.filters.length ? ['-vf', enc.filters.join(',')] : []), ...enc.args]
}

/** Full argument list for recording one segment of video (no sound) into a crash-safe MKV file. */
export function recordArgs(o: CaptureOptions, outPath: string): string[] {
  return [
    '-hide_banner', '-y', '-loglevel', 'warning',
    ...captureEncode(o),
    '-an',
    '-progress', 'pipe:1', '-stats_period', '0.25', '-nostats',
    '-f', 'matroska', outPath
  ]
}

/** Short test encode used to find out which capture method + encoder works on this computer. */
export function probeArgs(o: CaptureOptions): string[] {
  // A still desktop gives Windows Graphics Capture only one frame, so test without the steady-rate filter.
  return ['-hide_banner', '-loglevel', 'error', ...rawCaptureEncode(o), '-frames:v', '1', '-an', '-f', 'null', '-']
}

/** Like captureEncode, but frames are passed on as they arrive (no steady-rate filter). */
function rawCaptureEncode(o: CaptureOptions): string[] {
  const src = captureSource(o)
  const enc = encodeParts(o.encoder, o.quality, o.fps, isHw(o.backend), pixelRate(o) > HEAVY)
  if (src.filter) {
    const raw = src.filter.replace(/,fps=[\d/.]+$/, '')
    return ['-filter_complex', `${[raw, ...enc.filters].join(',')}[v]`, '-map', '[v]', ...enc.args, '-fps_mode', 'passthrough']
  }
  return [...src.input!, ...(enc.filters.length ? ['-vf', enc.filters.join(',')] : []), ...enc.args]
}

/** "Test my PC": record for a few seconds without the steady-rate filter, counting real frames. */
export function benchArgs(o: CaptureOptions, seconds: number, outPath: string): string[] {
  return ['-hide_banner', '-y', '-loglevel', 'warning', ...rawCaptureEncode(o), '-t', String(seconds), '-an', '-progress', 'pipe:1', '-stats_period', '0.5', '-nostats', '-f', 'matroska', outPath]
}

/** Parse FFmpeg "-progress" key=value lines. */
export function parseProgress(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const i = line.indexOf('=')
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  return out
}

// ---------------------------------------------------------------- assembling the final file

export interface RecordedSegment {
  video: string
  duration: number // seconds of video in this segment
  mic?: string
  micOffset?: number // seconds between video start and mic start (positive = mic started later)
  desk?: string
  deskOffset?: number
}

export interface FinishPlan {
  args: string[] // ffmpeg arguments (output path last)
  audioTracks: ('mix' | 'mic' | 'desk')[] // order of audio streams in the output
}

function trackChain(inputIdx: number | undefined, offset: number, duration: number, label: string): string {
  const d = duration.toFixed(4)
  if (inputIdx === undefined) return `aevalsrc=0|0:s=48000:d=${d}[${label}]`
  const shift =
    offset > 0.0005
      ? `adelay=delays=${Math.round(offset * 1000)}:all=1,`
      : offset < -0.0005
        ? `atrim=start=${(-offset).toFixed(4)},asetpts=PTS-STARTPTS,`
        : ''
  return `[${inputIdx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,${shift}apad,atrim=0:${d},asetpts=PTS-STARTPTS[${label}]`
}

/**
 * One FFmpeg run that joins all segments into an MP4: video copied as-is, then
 * sound track 1 = mic + desktop mixed (what normal players play), 2 = mic, 3 = desktop.
 */
export interface Reencode {
  w: number
  h: number
  fps: number
  encArgs: string[] // encoder arguments for normal (system memory) frames
}

/**
 * Usually the video is copied as-is (fast). When segments differ in size (the screen resolution
 * changed mid-recording), pass `reencode` to scale them all to one size and encode once.
 */
export function buildFinishPlan(segments: RecordedSegment[], concatList: string, outPath: string, reencode?: Reencode): FinishPlan {
  const hasMic = segments.some((s) => s.mic)
  const hasDesk = segments.some((s) => s.desk)
  const args = ['-hide_banner', '-y', '-loglevel', 'error']
  const filters: string[] = []
  let next: number
  if (reencode) {
    const { w, h, fps } = reencode
    segments.forEach((s, i) => {
      args.push('-i', s.video)
      filters.push(`[${i}:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},format=yuv420p[sv${i}]`)
    })
    filters.push(`${segments.map((_, i) => `[sv${i}]`).join('')}concat=n=${segments.length}:v=1:a=0[vout]`)
    next = segments.length
  } else {
    args.push('-f', 'concat', '-safe', '0', '-i', concatList)
    next = 1
  }
  const build = (kind: 'mic' | 'desk'): void => {
    const labels: string[] = []
    segments.forEach((s, i) => {
      const file = kind === 'mic' ? s.mic : s.desk
      let idx: number | undefined
      if (file) {
        args.push('-i', file)
        idx = next++
      }
      const label = `${kind}${i}`
      filters.push(trackChain(idx, (kind === 'mic' ? s.micOffset : s.deskOffset) || 0, s.duration, label))
      labels.push(`[${label}]`)
    })
    filters.push(`${labels.join('')}concat=n=${labels.length}:v=0:a=1[${kind}]`)
  }
  if (hasMic) build('mic')
  if (hasDesk) build('desk')

  const audioTracks: FinishPlan['audioTracks'] = []
  const maps: string[] = ['-map', reencode ? '[vout]' : '0:v:0']
  if (hasMic && hasDesk) {
    filters.push('[mic]asplit=2[mic_a][mic_b]', '[desk]asplit=2[desk_a][desk_b]', '[mic_a][desk_a]amix=inputs=2:normalize=0:duration=longest,alimiter=limit=0.98:level=0[mix]')
    maps.push('-map', '[mix]', '-map', '[mic_b]', '-map', '[desk_b]')
    audioTracks.push('mix', 'mic', 'desk')
  } else if (hasMic) {
    maps.push('-map', '[mic]')
    audioTracks.push('mic')
  } else if (hasDesk) {
    maps.push('-map', '[desk]')
    audioTracks.push('desk')
  }
  if (filters.length) args.push('-filter_complex', filters.join(';'))
  args.push(...maps, ...(reencode ? reencode.encArgs : ['-c:v', 'copy']))
  if (audioTracks.length) args.push('-c:a', 'aac', '-b:a', '256k', '-ar', '48000')
  const titles = { mix: 'Mic + desktop sound', mic: 'Microphone', desk: 'Desktop sound' }
  audioTracks.forEach((t, i) => {
    args.push(`-metadata:s:a:${i}`, `title=${titles[t]}`, `-metadata:s:a:${i}`, `handler_name=${titles[t]}`, `-disposition:a:${i}`, i === 0 ? 'default' : '0')
  })
  args.push('-movflags', '+faststart', outPath)
  return { args, audioTracks }
}

/** Contents of an FFmpeg concat list file. */
export function concatListText(files: string[]): string {
  return files.map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n') + '\n'
}

/** Estimate when (wall clock, ms) the first captured frame was taken, from progress reports. */
export class StartEstimator {
  best = Infinity
  report(wallMs: number, outTimeUs: number): void {
    if (outTimeUs <= 0) return
    const est = wallMs - outTimeUs / 1000
    if (est < this.best) this.best = est
  }
  get ready(): boolean {
    return isFinite(this.best)
  }
}

/** Physical-pixel area for a rectangle given in screen-independent pixels relative to a display. */
export function physicalArea(
  rect: { x: number; y: number; w: number; h: number },
  scale: number,
  maxW: number,
  maxH: number
): { x: number; y: number; w: number; h: number } {
  let x = Math.max(0, Math.round(rect.x * scale))
  let y = Math.max(0, Math.round(rect.y * scale))
  let w = even(Math.min(Math.round(rect.w * scale), maxW - x))
  let h = even(Math.min(Math.round(rect.h * scale), maxH - y))
  if (w < 16) w = Math.min(16, even(maxW))
  if (h < 16) h = Math.min(16, even(maxH))
  if (x + w > maxW) x = Math.max(0, maxW - w)
  if (y + h > maxH) y = Math.max(0, maxH - h)
  return { x, y, w, h }
}
