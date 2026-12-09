// Shared data model for projects. Used by both the app window and the export engine.

export type TrackKind = 'video' | 'audio'
export type TrackRole = 'main' | 'overlay' | 'text' | 'clip' | 'voice' | 'music' | 'sfx'

export interface Track {
  id: string
  name: string
  kind: TrackKind
  role: TrackRole
  muted: boolean
  solo: boolean
  hidden: boolean
  volume: number // 0..2 (1 = 100%)
}

export type MediaType = 'video' | 'audio' | 'image'

export interface MediaItem {
  id: string
  name: string
  path: string // original file on disk
  playPath: string // file used for preview playback (original, or a proxy copy)
  type: MediaType
  duration: number // seconds (images: 0)
  width: number
  height: number
  hasAudio: boolean
  hasVideo: boolean
  thumbStrip?: string // path to filmstrip image
  thumbCount?: number
}

export type Fit = 'fit' | 'fill' | 'blur'
export type TransitionType = 'none' | 'fade' | 'cross'

export interface Transition {
  type: TransitionType
  duration: number
}

export interface VisualProps {
  x: number // center, 0..1 of frame width
  y: number // center, 0..1 of frame height
  scale: number // 1 = full frame
  opacity: number // 0..1
  fit: Fit
}

export interface Effects {
  brightness: number // -100..100
  contrast: number // 0..200 (100 = normal)
  saturation: number // 0..200 (100 = normal)
  grayscale: boolean
  blur: number // 0..50 (pixels at 1080p)
  zoom: number // 1 = none; 1.3 = 30% punch-in
  zoomEnd: number // used when zoomAnimate: zoom at end of clip
  zoomAnimate: boolean
  zoomX: number // focus point 0..1
  zoomY: number
  shake: number // 0..100
}

export type TextStyle = 'caption' | 'title' | 'lowerthird' | 'bold'

export interface TextProps {
  text: string
  font: string
  size: number // fraction of frame height (e.g. 0.06)
  color: string
  bold: boolean
  italic: boolean
  outline: boolean
  outlineColor: string
  box: boolean
  boxColor: string
  boxOpacity: number
  shadow: boolean
  align: 'left' | 'center' | 'right'
  x: number // anchor 0..1
  y: number
}

export interface AudioProps {
  volume: number // 0..2
  fadeIn: number // seconds
  fadeOut: number
  denoise: boolean
  enhance: boolean
  processedPath?: string // cleaned-up audio file (same timing as the source)
  processedKey?: string // which settings processedPath was made with
}

export interface BlurBox {
  x: number // center 0..1
  y: number
  w: number // 0..1 of frame
  h: number
  amount: number // 1..50
}

export type ClipType = 'video' | 'image' | 'audio' | 'text' | 'blur'

export interface Clip {
  id: string
  trackId: string
  type: ClipType
  name: string
  mediaId?: string
  start: number // position on the timeline (seconds)
  in: number // source in-point (seconds)
  out: number // source out-point (seconds). duration = out - in
  linkId?: string // video + its detached audio share a linkId
  visual?: VisualProps
  effects?: Effects
  transIn: Transition
  transOut: Transition
  text?: TextProps
  audio?: AudioProps
  blurBox?: BlurBox
  speed?: number // playback speed (1 = normal, 0.5 = slow motion, 2 = fast). Video and sound only.
  reverse?: ReverseInfo // set when the clip plays backwards
}

/** A pre-made backwards copy of part of a source file. File time 0 = source time srcOut. */
export interface ReverseInfo {
  path: string
  srcIn: number
  srcOut: number
}

export type Format = 'landscape' | 'portrait'

export interface Project {
  version: 1
  name: string
  format: Format
  tracks: Track[]
  clips: Clip[]
  media: MediaItem[]
  markers: number[]
  ducking: { enabled: boolean; amount: number } // amount 0..1 (how much music is lowered)
  magnetic: boolean
}

export interface ExportSettings {
  outputPath: string
  format: Format
  height: number // 720 | 1080 | 1440 | 2160 (short side)
  fps: 30 | 60
  quality: 'best' | 'good' | 'small'
  normalizeLoudness: boolean
}

export interface ExportRequest {
  project: Project
  settings: ExportSettings
  textImages: Record<string, string> // clipId -> png path (full frame)
}

export interface ProbeResult {
  duration: number
  width: number
  height: number
  hasAudio: boolean
  hasVideo: boolean
  videoCodec?: string
  audioCodec?: string
  isImage: boolean
}

export const clipSpeed = (c: Clip): number => (c.type === 'video' || c.type === 'audio' ? c.speed || 1 : 1)
export const clipDuration = (c: Clip): number => (c.out - c.in) / clipSpeed(c)
export const clipEnd = (c: Clip): number => c.start + clipDuration(c)

/** Position in the original source file shown at `local` seconds into the clip. */
export function sourceAt(c: Clip, local: number): number {
  const s = clipSpeed(c)
  return c.reverse ? c.out - local * s : c.in + local * s
}

/**
 * Which file to read and where, to play this clip from `local` seconds in.
 * Reversed clips read their backwards copy forwards.
 */
export function playbackPos(c: Clip, local: number, mediaPath: string): { path: string; time: number } {
  const s = clipSpeed(c)
  if (c.reverse) return { path: c.reverse.path, time: Math.max(0, c.reverse.srcOut - c.out + local * s) }
  return { path: mediaPath, time: c.in + local * s }
}

/** ffmpeg atempo chain for a speed factor (each step must be 0.5..2). */
export function atempoChain(speed: number): string[] {
  const out: string[] = []
  let s = speed
  while (s > 2) {
    out.push('atempo=2')
    s /= 2
  }
  while (s < 0.5) {
    out.push('atempo=0.5')
    s /= 0.5
  }
  if (Math.abs(s - 1) > 1e-6) out.push(`atempo=${Math.round(s * 10000) / 10000}`)
  return out
}

export function frameSize(format: Format, shortSide: number): { w: number; h: number } {
  const long = Math.round((shortSide * 16) / 9 / 2) * 2
  return format === 'landscape' ? { w: long, h: shortSide } : { w: shortSide, h: long }
}

export function projectDuration(p: Project): number {
  let d = 0
  for (const c of p.clips) d = Math.max(d, clipEnd(c))
  return d
}

export const defaultEffects = (): Effects => ({
  brightness: 0,
  contrast: 100,
  saturation: 100,
  grayscale: false,
  blur: 0,
  zoom: 1,
  zoomEnd: 1.15,
  zoomAnimate: false,
  zoomX: 0.5,
  zoomY: 0.5,
  shake: 0
})

export const defaultVisual = (): VisualProps => ({ x: 0.5, y: 0.5, scale: 1, opacity: 1, fit: 'fit' })

export const noTransition = (): Transition => ({ type: 'none', duration: 0.5 })

export const defaultAudio = (): AudioProps => ({ volume: 1, fadeIn: 0, fadeOut: 0, denoise: false, enhance: false })

/** Which audio clips are audible, considering track mute and solo. */
export function audibleTracks(p: Project): Set<string> {
  const audio = p.tracks.filter((t) => t.kind === 'audio')
  const anySolo = audio.some((t) => t.solo)
  return new Set(audio.filter((t) => !t.muted && (!anySolo || t.solo)).map((t) => t.id))
}

/**
 * The time range a visual clip is shown, including the extra "handle" needed when the
 * next clip on the same track crossfades over it.
 */
export function crossfadeHandle(p: Project, c: Clip): number {
  const next = p.clips.find(
    (o) => o.trackId === c.trackId && o.id !== c.id && o.transIn.type === 'cross' && Math.abs(o.start - clipEnd(c)) < 0.02
  )
  return next ? Math.min(next.transIn.duration, clipDuration(next)) : 0
}

/** Geometry of a visual clip inside a frame of W x H (used by preview and export so they match). */
export function contentRect(
  fit: Fit,
  mediaW: number,
  mediaH: number,
  W: number,
  H: number,
  vis: VisualProps
): { x: number; y: number; w: number; h: number } {
  let bw = W
  let bh = H
  if (fit === 'fit' && mediaW > 0 && mediaH > 0) {
    const s = Math.min(W / mediaW, H / mediaH)
    bw = mediaW * s
    bh = mediaH * s
  }
  const w = Math.max(2, Math.round((bw * vis.scale) / 2) * 2)
  const h = Math.max(2, Math.round((bh * vis.scale) / 2) * 2)
  return { x: Math.round(vis.x * W - w / 2), y: Math.round(vis.y * H - h / 2), w, h }
}

/** Zoom level of a clip at local time t (seconds from clip start). */
export function zoomAt(e: Effects, t: number, dur: number): number {
  if (!e.zoomAnimate) return e.zoom
  const k = dur > 0 ? Math.min(1, Math.max(0, t / dur)) : 0
  return e.zoom + (e.zoomEnd - e.zoom) * k
}

/** Shake offset for local time t, as fraction of the clip's shorter side. */
export function shakeAmount(e: Effects): number {
  return (e.shake / 100) * 0.03
}
