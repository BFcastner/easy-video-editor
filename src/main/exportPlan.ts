// Turns a project into an FFmpeg command. Pure function so it can be tested on its own.
import {
  audibleTracks,
  clipDuration,
  clipEnd,
  contentRect,
  crossfadeHandle,
  frameSize,
  projectDuration,
  shakeAmount,
  clipSpeed,
  playbackPos,
  atempoChain,
  type Clip,
  type ExportRequest,
  type MediaItem
} from '../shared/types.ts'

export interface ExportPlan {
  inputArgs: string[]
  filterGraph: string
  outputArgs: string[]
  duration: number
}

const n = (v: number): string => (Math.round(v * 10000) / 10000).toString()

export function buildExportPlan(req: ExportRequest): ExportPlan {
  const { project: p, settings: s, textImages } = req
  const { w: W, h: H } = frameSize(s.format, s.height)
  const F = s.fps
  const total = Math.max(0.1, projectDuration(p))
  const media = new Map<string, MediaItem>(p.media.map((m) => [m.id, m]))

  const inputs: string[] = []
  let inputCount = 0
  const addInput = (args: string[]): number => {
    inputs.push(...args)
    return inputCount++
  }
  const graph: string[] = []
  let label = 0
  const L = (prefix: string): string => `${prefix}${label++}`

  // ---------- Video ----------
  let base = L('base')
  graph.push(`color=c=black:s=${W}x${H}:r=${F}:d=${n(total)},format=yuv420p[${base}]`)

  const videoTracks = p.tracks.filter((t) => t.kind === 'video' && !t.hidden).reverse() // bottom first
  for (const track of videoTracks) {
    const clips = p.clips.filter((c) => c.trackId === track.id).sort((a, b) => a.start - b.start)
    for (const c of clips) {
      const dur = clipDuration(c)
      if (dur <= 0.001) continue
      const start = c.start
      if (c.type === 'text') {
        const png = textImages[c.id]
        if (!png) continue
        const k = addInput(['-loop', '1', '-framerate', String(F), '-t', n(dur), '-i', png])
        const chain = [`[${k}:v]format=rgba`, ...alphaFades(c, dur), `setpts=PTS-STARTPTS+${n(start)}/TB`]
        const v = L('t')
        graph.push(`${chain.join(',')}[${v}]`)
        const next = L('base')
        graph.push(`[${base}][${v}]overlay=x=0:y=0:eof_action=pass:enable='between(t,${n(start)},${n(start + dur)})'[${next}]`)
        base = next
        continue
      }
      if (c.type === 'blur' && c.blurBox) {
        const b = c.blurBox
        const bw = Math.max(2, Math.round((b.w * W) / 2) * 2)
        const bh = Math.max(2, Math.round((b.h * H) / 2) * 2)
        const bx = Math.max(0, Math.round(b.x * W - bw / 2))
        const by = Math.max(0, Math.round(b.y * H - bh / 2))
        const cw = Math.min(bw, W - bx)
        const ch = Math.min(bh, H - by)
        const a = L('ba')
        const bb = L('bb')
        const bl = L('bl')
        graph.push(`[${base}]split[${a}][${bb}]`)
        graph.push(`[${bb}]crop=${cw}:${ch}:${bx}:${by},gblur=sigma=${n((b.amount * H) / 1080)}:steps=2[${bl}]`)
        const next = L('base')
        graph.push(`[${a}][${bl}]overlay=x=${bx}:y=${by}:enable='between(t,${n(start)},${n(start + dur)})'[${next}]`)
        base = next
        continue
      }
      if (c.type !== 'video' && c.type !== 'image') continue
      const m = c.mediaId ? media.get(c.mediaId) : undefined
      if (!m || !c.visual) continue
      const handle = crossfadeHandle(p, c)
      const len = dur + handle
      const speed = clipSpeed(c)
      const pos = playbackPos(c, 0, m.path)
      const k =
        c.type === 'image'
          ? addInput(['-loop', '1', '-framerate', String(F), '-t', n(len), '-i', m.path])
          : addInput(['-ss', n(pos.time), '-t', n(len * speed), '-i', pos.path])
      const vis = c.visual
      const rect = contentRect(vis.fit, m.width, m.height, W, H, vis)
      const chain: string[] = [`[${k}:v]setpts=${speed !== 1 ? `(PTS-STARTPTS)/${n(speed)}` : 'PTS-STARTPTS'}`, `fps=${F}`]
      if (c.type === 'video') chain.push(`tpad=stop_mode=clone:stop_duration=${n(handle + 2 / F)}`)

      // Layout into the clip rectangle.
      let layoutLabel = ''
      if (vis.fit === 'blur') {
        const src = L('src')
        const a = L('la')
        const bgl = L('lb')
        const bg = L('bg')
        const fg = L('fg')
        layoutLabel = L('lay')
        graph.push(`${chain.join(',')},split[${a}][${bgl}]`)
        graph.push(
          `[${bgl}]scale=${rect.w}:${rect.h}:force_original_aspect_ratio=increase,crop=${rect.w}:${rect.h},gblur=sigma=${n((25 * H) / 1080)}:steps=2,colorchannelmixer=rr=0.8:gg=0.8:bb=0.8[${bg}]`
        )
        graph.push(`[${a}]scale=${rect.w}:${rect.h}:force_original_aspect_ratio=decrease[${fg}]`)
        graph.push(`[${bg}][${fg}]overlay=x=(main_w-overlay_w)/2:y=(main_h-overlay_h)/2,setsar=1[${layoutLabel}]`)
        void src
      } else {
        layoutLabel = L('lay')
        const fitChain =
          vis.fit === 'fill'
            ? `scale=${rect.w}:${rect.h}:force_original_aspect_ratio=increase,crop=${rect.w}:${rect.h}`
            : `scale=${rect.w}:${rect.h}`
        graph.push(`${chain.join(',')},${fitChain},setsar=1[${layoutLabel}]`)
      }

      const fx: string[] = []
      const e = c.effects
      if (e) {
        const zoomOn = e.zoomAnimate ? e.zoom !== 1 || e.zoomEnd !== 1 : e.zoom !== 1
        if (zoomOn) {
          const frames = Math.max(1, Math.round(dur * F))
          const z = e.zoomAnimate ? `${n(e.zoom)}+(${n(e.zoomEnd - e.zoom)})*min(1,on/${frames})` : n(e.zoom)
          fx.push(
            `zoompan=z='${z}':x='max(0,min(iw-iw/zoom,${n(e.zoomX)}*iw-iw/zoom/2))':y='max(0,min(ih-ih/zoom,${n(e.zoomY)}*ih-ih/zoom/2))':d=1:s=${rect.w}x${rect.h}:fps=${F}`
          )
        }
        if (e.shake > 0) {
          const a = Math.max(1, Math.round(shakeAmount(e) * Math.min(rect.w, rect.h)))
          fx.push(
            `crop=${rect.w - 2 * a}:${rect.h - 2 * a}:x='${a}+${a}*sin(t*41)':y='${a}+${a}*cos(t*37)'`,
            `scale=${rect.w}:${rect.h}`
          )
        }
        if (e.brightness !== 0) {
          const k2 = n(1 + e.brightness / 100)
          fx.push(`colorchannelmixer=rr=${k2}:gg=${k2}:bb=${k2}`)
        }
        if (e.contrast !== 100 || e.saturation !== 100) {
          fx.push(`eq=contrast=${n(e.contrast / 100)}:saturation=${n(e.saturation / 100)}`)
        }
        if (e.grayscale) fx.push('hue=s=0')
        if (e.blur > 0) fx.push(`gblur=sigma=${n((e.blur * H) / 1080)}:steps=2`)
      }
      fx.push('format=rgba')
      if (vis.opacity < 1) fx.push(`colorchannelmixer=aa=${n(vis.opacity)}`)
      fx.push(...alphaFades(c, dur))
      fx.push(`setpts=PTS+${n(start)}/TB`)
      const v = L('v')
      graph.push(`[${layoutLabel}]${fx.join(',')}[${v}]`)
      const next = L('base')
      graph.push(
        `[${base}][${v}]overlay=x=${rect.x}:y=${rect.y}:eof_action=pass:enable='between(t,${n(start)},${n(start + len)})'[${next}]`
      )
      base = next
    }
  }
  graph.push(`[${base}]format=yuv420p[vout]`)

  // ---------- Audio ----------
  const audible = audibleTracks(p)
  const trackById = new Map(p.tracks.map((t) => [t.id, t]))
  const voice: string[] = []
  const rest: string[] = []
  for (const c of p.clips) {
    if (c.type !== 'audio' || !audible.has(c.trackId) || !c.audio) continue
    const m = c.mediaId ? media.get(c.mediaId) : undefined
    if (!m || !m.hasAudio) continue
    const t = trackById.get(c.trackId)!
    const dur = clipDuration(c)
    if (dur <= 0.001) continue
    const vol = c.audio.volume * t.volume
    if (vol <= 0) continue
    const speed = clipSpeed(c)
    const pos = playbackPos(c, 0, c.audio.processedPath || m.path)
    const k = addInput(['-ss', n(pos.time), '-t', n(dur * speed), '-i', pos.path])
    const chain = [
      `[${k}:a]aresample=48000`,
      'aformat=sample_fmts=fltp:channel_layouts=stereo',
      'asetpts=PTS-STARTPTS',
      ...atempoChain(speed),
      `volume=${n(vol)}`
    ]
    const fi = Math.min(c.audio.fadeIn, dur)
    const fo = Math.min(c.audio.fadeOut, dur)
    if (fi > 0) chain.push(`afade=t=in:st=0:d=${n(fi)}`)
    if (fo > 0) chain.push(`afade=t=out:st=${n(dur - fo)}:d=${n(fo)}`)
    const ms = Math.round(c.start * 1000)
    if (ms > 0) chain.push(`adelay=${ms}:all=1`)
    const a = L('a')
    graph.push(`${chain.join(',')}[${a}]`)
    ;(t.role === 'voice' ? voice : rest).push(a)
  }

  const mix = (labels: string[]): string | null => {
    if (labels.length === 0) return null
    const out = L('mix')
    if (labels.length === 1) graph.push(`[${labels[0]}]anull[${out}]`)
    else graph.push(`${labels.map((x) => `[${x}]`).join('')}amix=inputs=${labels.length}:normalize=0:duration=longest[${out}]`)
    return out
  }
  let voiceMix = mix(voice)
  let restMix = mix(rest)
  if (p.ducking.enabled && voiceMix && restMix && p.ducking.amount > 0) {
    const v1 = L('vm')
    const sc = L('sc')
    const ducked = L('duck')
    graph.push(`[${voiceMix}]asplit[${v1}][${sc}]`)
    graph.push(
      `[${restMix}][${sc}]sidechaincompress=threshold=0.01:ratio=20:attack=20:release=400:mix=${n(Math.min(1, p.ducking.amount))}[${ducked}]`
    )
    voiceMix = v1
    restMix = ducked
  }
  const finals = [voiceMix, restMix].filter((x): x is string => !!x)
  const post: string[] = []
  if (s.normalizeLoudness) post.push('loudnorm=I=-14:TP=-1.5:LRA=11', 'aresample=48000')
  post.push('alimiter=limit=0.97:level=0')
  if (finals.length === 0) {
    graph.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${n(total)}[aout]`)
  } else {
    const head = finals.length === 1 ? `[${finals[0]}]anull` : `${finals.map((x) => `[${x}]`).join('')}amix=inputs=${finals.length}:normalize=0:duration=longest`
    graph.push(`${head},${post.join(',')},apad=whole_dur=${n(total)}[aout]`)
  }

  const crf = s.quality === 'best' ? 17 : s.quality === 'good' ? 20 : 24
  const outputArgs = [
    '-map', '[vout]',
    '-map', '[aout]',
    '-c:v', 'libx264',
    '-preset', s.quality === 'small' ? 'slow' : 'medium',
    '-crf', String(crf),
    '-pix_fmt', 'yuv420p',
    '-r', String(F),
    '-c:a', 'aac',
    '-b:a', s.quality === 'small' ? '160k' : '256k',
    '-ar', '48000',
    '-movflags', '+faststart',
    '-t', n(total)
  ]
  return { inputArgs: inputs, filterGraph: graph.join(';\n'), outputArgs, duration: total }
}

function alphaFades(c: Clip, dur: number): string[] {
  const out: string[] = []
  if (c.transIn.type !== 'none' && c.transIn.duration > 0) {
    out.push(`fade=t=in:st=0:d=${n(Math.min(c.transIn.duration, dur))}:alpha=1`)
  }
  if (c.transOut.type !== 'none' && c.transOut.duration > 0) {
    const d = Math.min(c.transOut.duration, dur)
    out.push(`fade=t=out:st=${n(dur - d)}:d=${n(d)}:alpha=1`)
  }
  return out
}

export { clipEnd }
