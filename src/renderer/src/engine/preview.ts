// The live preview: keeps video/audio players in sync with the timeline and draws each frame.
import {
  audibleTracks,
  clipDuration,
  clipEnd,
  contentRect,
  crossfadeHandle,
  projectDuration,
  shakeAmount,
  zoomAt,
  clipSpeed,
  playbackPos,
  sourceAt,
  type Clip,
  type MediaItem,
  type Project
} from '@shared/types'
import { peaksCache, useStore, useTime } from '../store'
import { drawText } from './text'

export const mediaUrl = (path: string): string => `media://file/${encodeURIComponent(path)}`

export const PREVIEW_SHORT = 720

interface AudioVoice {
  el: HTMLAudioElement
  src: string
  node: MediaElementAudioSourceNode
  gain: GainNode
  trackId: string
}

function fadeAlpha(c: Clip, local: number, dur: number): number {
  let a = 1
  if (c.transIn.type !== 'none' && c.transIn.duration > 0) a = Math.min(a, local / Math.min(c.transIn.duration, dur))
  if (c.transOut.type !== 'none' && c.transOut.duration > 0) a = Math.min(a, (dur - local) / Math.min(c.transOut.duration, dur))
  return Math.max(0, Math.min(1, a))
}

class Engine {
  canvas: HTMLCanvasElement | null = null
  private ctx: CanvasRenderingContext2D | null = null
  private videos = new Map<string, HTMLVideoElement>()
  private images = new Map<string, HTMLImageElement>()
  private voices = new Map<string, AudioVoice>()
  private actx: AudioContext | null = null
  private master: GainNode | null = null
  private trackNodes = new Map<string, { gain: GainNode; analyser: AnalyserNode }>()
  masterAnalyser: AnalyserNode | null = null
  private last = performance.now()
  private duck = 0
  private raf = 0
  private needsDraw = true

  start(): void {
    const loop = (): void => {
      this.tick()
      this.raf = requestAnimationFrame(loop)
    }
    this.raf = requestAnimationFrame(loop)
    useStore.subscribe(() => (this.needsDraw = true))
    useTime.subscribe(() => (this.needsDraw = true))
  }

  attach(canvas: HTMLCanvasElement | null): void {
    this.canvas = canvas
    this.ctx = canvas ? canvas.getContext('2d') : null
    this.needsDraw = true
  }

  private ensureAudio(): AudioContext {
    if (!this.actx) {
      this.actx = new AudioContext({ latencyHint: 'playback' })
      this.master = this.actx.createGain()
      this.masterAnalyser = this.actx.createAnalyser()
      this.masterAnalyser.fftSize = 1024
      this.master.connect(this.masterAnalyser)
      this.masterAnalyser.connect(this.actx.destination)
    }
    if (this.actx.state === 'suspended') void this.actx.resume()
    return this.actx
  }

  trackAnalyser(trackId: string): AnalyserNode | null {
    return this.trackNodes.get(trackId)?.analyser ?? null
  }

  private trackNode(trackId: string): GainNode {
    const actx = this.ensureAudio()
    let n = this.trackNodes.get(trackId)
    if (!n) {
      const gain = actx.createGain()
      const analyser = actx.createAnalyser()
      analyser.fftSize = 1024
      gain.connect(analyser)
      analyser.connect(this.master!)
      n = { gain, analyser }
      this.trackNodes.set(trackId, n)
    }
    return n.gain
  }

  play(): void {
    const tm = useTime.getState()
    const dur = projectDuration(useStore.getState().project)
    if (tm.t >= dur - 0.05) useTime.setState({ t: 0 })
    this.ensureAudio()
    this.last = performance.now()
    useTime.setState({ playing: true, rate: 1 })
  }
  pause(): void {
    useTime.setState({ playing: false, rate: 1 })
  }
  toggle(): void {
    if (useTime.getState().playing) this.pause()
    else this.play()
  }
  shuttle(dir: 1 | -1): void {
    const { playing, rate } = useTime.getState()
    this.ensureAudio()
    this.last = performance.now()
    let r: number
    if (!playing || Math.sign(rate) !== dir) r = dir
    else r = Math.max(-8, Math.min(8, rate * 2))
    useTime.setState({ playing: true, rate: r })
  }
  seek(t: number): void {
    const dur = projectDuration(useStore.getState().project)
    useTime.setState({ t: Math.max(0, Math.min(t, Math.max(dur, 0))) })
  }

  private tick(): void {
    const now = performance.now()
    const dt = Math.min(0.1, (now - this.last) / 1000)
    this.last = now
    const { project } = useStore.getState()
    const tm = useTime.getState()
    let t = tm.t
    if (tm.playing) {
      t += dt * tm.rate
      const dur = projectDuration(project)
      if (t >= dur) {
        t = dur
        useTime.setState({ t, playing: false, rate: 1 })
      } else if (t <= 0 && tm.rate < 0) {
        t = 0
        useTime.setState({ t, playing: false, rate: 1 })
      } else useTime.setState({ t })
    }
    const playing = useTime.getState().playing
    const rate = useTime.getState().rate
    this.syncVideos(project, t, playing && rate > 0, rate)
    this.syncAudio(project, t, playing && rate > 0 && rate <= 2, rate, dt)
    if (playing || this.needsDraw || this.anySeeking()) {
      this.draw(project, t)
      this.needsDraw = false
    }
  }

  private anySeeking(): boolean {
    for (const v of this.videos.values()) if (v.seeking || v.readyState < 2) return true
    return false
  }

  private media(p: Project, id?: string): MediaItem | undefined {
    return id ? p.media.find((m) => m.id === id) : undefined
  }

  // ---------------------------------------------------------------- video

  private syncVideos(p: Project, t: number, playing: boolean, rate: number): void {
    const keep = new Set<string>()
    for (const c of p.clips) {
      if (c.type !== 'video') continue
      const handle = crossfadeHandle(p, c)
      const end = clipEnd(c) + handle
      const upcoming = c.start > t && c.start - t < 2
      const active = t >= c.start && t < end
      if (!active && !upcoming) continue
      const m = this.media(p, c.mediaId)
      if (!m) continue
      keep.add(c.id)
      let v = this.videos.get(c.id)
      const pos = playbackPos(c, Math.max(0, t - c.start), m.playPath)
      const url = mediaUrl(pos.path)
      const fileDur = c.reverse ? c.reverse.srcOut - c.reverse.srcIn : m.duration
      if (!v || v.dataset.src !== url) {
        v?.pause()
        v = document.createElement('video')
        v.muted = true
        v.preload = 'auto'
        v.playsInline = true
        v.dataset.src = url
        v.src = url
        v.addEventListener('seeked', () => (this.needsDraw = true))
        v.addEventListener('loadeddata', () => (this.needsDraw = true))
        this.videos.set(c.id, v)
      }
      const target = Math.min(pos.time, Math.max(0, fileDur - 0.04))
      const speed = clipSpeed(c)
      if (active && playing) {
        v.playbackRate = Math.min(16, rate * speed)
        if (v.paused) {
          if (Math.abs(v.currentTime - target) > 0.05) v.currentTime = target
          void v.play().catch(() => undefined)
        } else if (Math.abs(v.currentTime - target) > 0.25 * Math.max(1, rate * speed)) v.currentTime = target
      } else {
        if (!v.paused) v.pause()
        if (!v.seeking && Math.abs(v.currentTime - target) > 0.02 && v.readyState >= 1) v.currentTime = target
      }
    }
    for (const [id, v] of this.videos) {
      if (!keep.has(id)) {
        v.pause()
        v.removeAttribute('src')
        v.load()
        this.videos.delete(id)
      }
    }
  }

  private image(m: MediaItem): HTMLImageElement {
    let img = this.images.get(m.id)
    if (!img) {
      img = new Image()
      img.src = mediaUrl(m.playPath)
      img.onload = () => (this.needsDraw = true)
      this.images.set(m.id, img)
    }
    return img
  }

  // ---------------------------------------------------------------- audio

  private syncAudio(p: Project, t: number, playing: boolean, rate: number, dt: number): void {
    const keep = new Set<string>()
    const audible = audibleTracks(p)
    const tracks = new Map(p.tracks.map((tr) => [tr.id, tr]))
    // Voice level for auto-ducking preview.
    let voiceLevel = 0
    if (p.ducking.enabled) {
      for (const c of p.clips) {
        if (c.type !== 'audio' || t < c.start || t >= clipEnd(c)) continue
        const tr = tracks.get(c.trackId)
        if (tr?.role !== 'voice' || !audible.has(tr.id)) continue
        const m = this.media(p, c.mediaId)
        const peaks = m ? peaksCache.get(m.path) : undefined
        if (!peaks) continue
        const i = Math.floor(sourceAt(c, t - c.start) * 100)
        let lv = 0
        for (let k = i - 3; k <= i + 3; k++) if (k >= 0 && k < peaks.length) lv = Math.max(lv, peaks[k])
        voiceLevel = Math.max(voiceLevel, lv * (c.audio?.volume ?? 1))
      }
    }
    const target = voiceLevel > 0.03 ? 1 : 0
    const k = target > this.duck ? Math.min(1, dt / 0.03) : Math.min(1, dt / 0.4)
    this.duck += (target - this.duck) * k

    if (!this.actx) return
    for (const c of p.clips) {
      if (c.type !== 'audio' || !c.audio) continue
      const active = t >= c.start && t < clipEnd(c)
      const upcoming = c.start > t && c.start - t < 1.5
      if (!active && !upcoming) continue
      const m = this.media(p, c.mediaId)
      if (!m || !m.hasAudio) continue
      keep.add(c.id)
      const local0 = Math.max(0, t - c.start)
      const pos = playbackPos(c, local0, c.audio.processedPath || m.playPath)
      const src = mediaUrl(pos.path)
      let v = this.voices.get(c.id)
      if (!v || v.src !== src) {
        if (v) this.dropVoice(c.id, v)
        const el = new Audio()
        el.crossOrigin = 'anonymous'
        el.preload = 'auto'
        el.src = src
        const node = this.actx.createMediaElementSource(el)
        const gain = this.actx.createGain()
        gain.gain.value = 0
        node.connect(gain)
        gain.connect(this.trackNode(c.trackId))
        v = { el, src, node, gain, trackId: c.trackId }
        this.voices.set(c.id, v)
      }
      if (v.trackId !== c.trackId) {
        // the clip moved to another track: re-route it
        v.gain.disconnect()
        v.gain.connect(this.trackNode(c.trackId))
        v.trackId = c.trackId
      }
      const local = t - c.start
      const dur = clipDuration(c)
      const want = pos.time
      const speed = clipSpeed(c)
      const tr = tracks.get(c.trackId)
      let g = c.audio.volume * (tr && audible.has(tr.id) ? tr.volume : 0)
      if (c.audio.fadeIn > 0) g *= Math.min(1, local / c.audio.fadeIn)
      if (c.audio.fadeOut > 0) g *= Math.min(1, (dur - local) / c.audio.fadeOut)
      if (tr && tr.role !== 'voice' && p.ducking.enabled) g *= 1 - p.ducking.amount * 0.95 * this.duck
      g = Math.max(0, g)
      v.gain.gain.setTargetAtTime(active && playing ? g : 0, this.actx.currentTime, 0.015)
      if (active && playing) {
        v.el.playbackRate = Math.min(16, rate * speed)
        if (v.el.paused) {
          v.el.currentTime = want
          void v.el.play().catch(() => undefined)
        } else if (Math.abs(v.el.currentTime - want) > 0.15 * Math.max(1, speed)) v.el.currentTime = want
      } else {
        if (!v.el.paused) v.el.pause()
        if (!active && Math.abs(v.el.currentTime - pos.time) > 0.1) v.el.currentTime = pos.time
      }
    }
    for (const [id, v] of this.voices) if (!keep.has(id)) this.dropVoice(id, v)
  }

  private dropVoice(id: string, v: AudioVoice): void {
    v.el.pause()
    try {
      v.gain.disconnect()
      v.node.disconnect()
    } catch {
      /* ignore */
    }
    v.el.removeAttribute('src')
    v.el.load()
    this.voices.delete(id)
  }

  // ---------------------------------------------------------------- drawing

  private draw(p: Project, t: number): void {
    const ctx = this.ctx
    const cv = this.canvas
    if (!ctx || !cv) return
    const W = cv.width
    const H = cv.height
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalAlpha = 1
    ctx.filter = 'none'
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, W, H)
    const tracks = p.tracks.filter((tr) => tr.kind === 'video' && !tr.hidden).reverse()
    for (const tr of tracks) {
      const clips = p.clips.filter((c) => c.trackId === tr.id).sort((a, b) => a.start - b.start)
      for (const c of clips) {
        const handle = c.type === 'video' || c.type === 'image' ? crossfadeHandle(p, c) : 0
        if (t < c.start || t >= clipEnd(c) + handle) continue
        this.drawClip(ctx, p, c, t - c.start, W, H)
      }
    }
  }

  drawClip(ctx: CanvasRenderingContext2D, p: Project, c: Clip, local: number, W: number, H: number): void {
    const dur = clipDuration(c)
    if (c.type === 'text' && c.text) {
      drawText(ctx, c.text, W, H, fadeAlpha(c, local, dur))
      return
    }
    if (c.type === 'blur' && c.blurBox) {
      const b = c.blurBox
      const bw = b.w * W
      const bh = b.h * H
      const bx = b.x * W - bw / 2
      const by = b.y * H - bh / 2
      ctx.save()
      ctx.beginPath()
      ctx.rect(bx, by, bw, bh)
      ctx.clip()
      ctx.filter = `blur(${(b.amount * H) / 1080}px)`
      ctx.drawImage(ctx.canvas, 0, 0)
      ctx.restore()
      return
    }
    const m = this.media(p, c.mediaId)
    if (!m || !c.visual) return
    let src: CanvasImageSource | null = null
    let sw = m.width
    let sh = m.height
    if (c.type === 'video') {
      const v = this.videos.get(c.id)
      if (!v || v.readyState < 2) return
      src = v
      sw = v.videoWidth || sw
      sh = v.videoHeight || sh
    } else {
      const img = this.image(m)
      if (!img.complete || !img.naturalWidth) return
      src = img
      sw = img.naturalWidth
      sh = img.naturalHeight
    }
    const vis = c.visual
    const e = c.effects
    const rect = contentRect(vis.fit, m.width || sw, m.height || sh, W, H, vis)
    ctx.save()
    ctx.globalAlpha = vis.opacity * fadeAlpha(c, local, dur)
    ctx.beginPath()
    ctx.rect(rect.x, rect.y, rect.w, rect.h)
    ctx.clip()
    ctx.translate(rect.x, rect.y)
    if (e && e.shake > 0) {
      const a = Math.max(1, shakeAmount(e) * Math.min(rect.w, rect.h))
      const ox = a + a * Math.sin(local * 41)
      const oy = a + a * Math.cos(local * 37)
      ctx.scale(rect.w / (rect.w - 2 * a), rect.h / (rect.h - 2 * a))
      ctx.translate(-ox, -oy)
    }
    if (e) {
      const z = zoomAt(e, local, dur)
      if (z !== 1) {
        const x0 = Math.max(0, Math.min(1 - 1 / z, e.zoomX - 0.5 / z))
        const y0 = Math.max(0, Math.min(1 - 1 / z, e.zoomY - 0.5 / z))
        ctx.scale(z, z)
        ctx.translate(-x0 * rect.w, -y0 * rect.h)
      }
    }
    const filters: string[] = []
    if (e) {
      if (e.brightness !== 0) filters.push(`brightness(${1 + e.brightness / 100})`)
      if (e.contrast !== 100) filters.push(`contrast(${e.contrast / 100})`)
      if (e.saturation !== 100) filters.push(`saturate(${e.saturation / 100})`)
      if (e.grayscale) filters.push('grayscale(1)')
      if (e.blur > 0) filters.push(`blur(${(e.blur * H) / 1080}px)`)
    }
    const fx = filters.join(' ') || 'none'
    const cover = (): [number, number, number, number] => {
      const s = Math.max(rect.w / sw, rect.h / sh)
      const cw = rect.w / s
      const ch = rect.h / s
      return [(sw - cw) / 2, (sh - ch) / 2, cw, ch]
    }
    if (vis.fit === 'fill') {
      ctx.filter = fx
      ctx.drawImage(src, ...cover(), 0, 0, rect.w, rect.h)
    } else if (vis.fit === 'blur') {
      ctx.filter = `blur(${(25 * H) / 1080}px) brightness(0.8)` + (fx !== 'none' ? ' ' + fx : '')
      ctx.drawImage(src, ...cover(), 0, 0, rect.w, rect.h)
      const s = Math.min(rect.w / sw, rect.h / sh)
      const fw = sw * s
      const fh = sh * s
      ctx.filter = fx
      ctx.drawImage(src, (rect.w - fw) / 2, (rect.h - fh) / 2, fw, fh)
    } else {
      ctx.filter = fx
      ctx.drawImage(src, 0, 0, rect.w, rect.h)
    }
    ctx.restore()
  }
}

export const engine = new Engine()
