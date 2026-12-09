// Pure helpers that build FFmpeg arguments for screen recording. No Electron imports, so the
// test suite can exercise them directly.

/** How the screen is grabbed. ddagrab = Windows Desktop Duplication (GPU, low overhead). */
export type Backend = 'ddagrab' | 'gdigrab' | 'x11grab' | 'test'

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

/** Area to capture, in physical pixels. x/y are relative to the captured output (ddagrab) or absolute (others). */
export interface CaptureArea {
  outputIdx: number
  x: number
  y: number
  w: number
  h: number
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

/** Input arguments that grab the screen. */
export function captureInput(o: CaptureOptions): string[] {
  const w = even(o.area.w)
  const h = even(o.area.h)
  const x = Math.round(o.area.x)
  const y = Math.round(o.area.y)
  switch (o.backend) {
    case 'ddagrab':
      return [
        '-f', 'lavfi',
        '-i', `ddagrab=output_idx=${o.area.outputIdx}:framerate=${o.fps}:draw_mouse=${o.drawMouse ? 1 : 0}:video_size=${w}x${h}:offset_x=${x}:offset_y=${y}`
      ]
    case 'gdigrab':
      return [
        '-f', 'gdigrab', '-framerate', String(o.fps), '-draw_mouse', o.drawMouse ? '1' : '0',
        '-offset_x', String(x), '-offset_y', String(y), '-video_size', `${w}x${h}`,
        '-thread_queue_size', '512', '-i', 'desktop'
      ]
    case 'x11grab':
      return [
        '-f', 'x11grab', '-framerate', String(o.fps), '-draw_mouse', o.drawMouse ? '1' : '0',
        '-video_size', `${w}x${h}`, '-thread_queue_size', '512', '-i', `${o.x11Display || ':0'}+${x},${y}`
      ]
    case 'test':
      return ['-re', '-f', 'lavfi', '-i', `testsrc2=s=${w}x${h}:r=${o.fps}`]
  }
}

const QP: Record<RecQuality, number> = { high: 18, medium: 23, small: 28 }

/** Filters + encoder arguments. `hwInput` = frames arrive as GPU (D3D11) textures from ddagrab. */
export function encodeArgs(enc: EncoderId, quality: RecQuality, fps: number, hwInput: boolean): string[] {
  const q = QP[quality]
  const gop = String(Math.round(fps * 2))
  const toSw = hwInput ? 'hwdownload,format=bgra,' : ''
  const sw709 = (pix: string): string => `${toSw}scale=out_color_matrix=bt709:out_range=tv,format=${pix}`
  const tags709 = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv']
  switch (enc) {
    case 'nvenc':
      return [
        ...(hwInput ? [] : ['-vf', sw709('yuv420p'), ...tags709]),
        '-c:v', 'h264_nvenc', '-preset', 'p4', '-tune', 'hq', '-rc', 'vbr', '-cq', String(q), '-b:v', '0',
        '-profile:v', 'high', '-g', gop
      ]
    case 'amf':
      return [
        ...(hwInput ? [] : ['-vf', sw709('nv12'), ...tags709]),
        '-c:v', 'h264_amf', '-usage', 'transcoding', '-quality', 'balanced', '-rc', 'cqp',
        '-qp_i', String(q), '-qp_p', String(q + 2), '-qp_b', String(q + 4), '-g', gop
      ]
    case 'amf-sw':
      return [
        '-vf', sw709('nv12'), ...tags709,
        '-c:v', 'h264_amf', '-usage', 'transcoding', '-quality', 'balanced', '-rc', 'cqp',
        '-qp_i', String(q), '-qp_p', String(q + 2), '-qp_b', String(q + 4), '-g', gop
      ]
    case 'qsv':
      return [
        '-vf', hwInput ? 'hwmap=derive_device=qsv,format=qsv,vpp_qsv=format=nv12' : sw709('nv12'),
        ...(hwInput ? [] : tags709),
        '-c:v', 'h264_qsv', '-preset', 'faster', '-global_quality', String(q + 2), '-look_ahead', '0', '-g', gop
      ]
    case 'qsv-sw':
      return [
        '-vf', sw709('nv12'), ...tags709,
        '-c:v', 'h264_qsv', '-preset', 'faster', '-global_quality', String(q + 2), '-look_ahead', '0', '-g', gop
      ]
    case 'x264':
      return [
        '-vf', sw709('yuv420p'), ...tags709,
        '-c:v', 'libx264', '-preset', fps > 30 ? 'superfast' : 'veryfast', '-crf', String(q + 1), '-g', gop
      ]
  }
}

/** Full argument list for recording one segment of video (no sound) into a crash-safe MKV file. */
export function recordArgs(o: CaptureOptions, outPath: string): string[] {
  return [
    '-hide_banner', '-y', '-loglevel', 'warning',
    ...captureInput(o),
    ...encodeArgs(o.encoder, o.quality, o.fps, o.backend === 'ddagrab'),
    '-an',
    '-progress', 'pipe:1', '-stats_period', '0.1', '-nostats',
    '-f', 'matroska', outPath
  ]
}

/** Short test encode used to find out which encoder works on this computer. */
export function probeArgs(o: CaptureOptions): string[] {
  return [
    '-hide_banner', '-loglevel', 'error',
    ...captureInput(o),
    ...encodeArgs(o.encoder, o.quality, o.fps, o.backend === 'ddagrab'),
    '-frames:v', '5', '-an', '-f', 'null', '-'
  ]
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
export function buildFinishPlan(segments: RecordedSegment[], concatList: string, outPath: string): FinishPlan {
  const hasMic = segments.some((s) => s.mic)
  const hasDesk = segments.some((s) => s.desk)
  const args = ['-hide_banner', '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', concatList]
  const filters: string[] = []
  let next = 1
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
  const maps: string[] = ['-map', '0:v:0']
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
  args.push(...maps, '-c:v', 'copy')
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
