// Media analysis: probing files, thumbnails, waveforms, playback proxies and audio clean-up.
import { app } from 'electron'
import { createHash } from 'crypto'
import { existsSync, mkdirSync, statSync, readFileSync, writeFileSync, renameSync, rmSync } from 'fs'
import { spawn } from 'child_process'
import { extname, join } from 'path'
import { ffmpegPath, ffprobePath, run } from './ffmpeg'
import type { ProbeResult } from '../shared/types'

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif'])
// Codecs the built-in player can show directly; anything else gets a playback copy.
const PLAYABLE_VIDEO = new Set(['h264', 'vp8', 'vp9', 'av1'])
const PLAYABLE_AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac', 'pcm_s16le', 'pcm_s24le', 'pcm_f32le', 'pcm_s32le', 'pcm_u8', 'alac'])

export function cacheDir(): string {
  const d = join(app.getPath('userData'), 'media-cache')
  if (!existsSync(d)) mkdirSync(d, { recursive: true })
  return d
}

function keyFor(path: string, extra = ''): string {
  let stamp = ''
  try {
    const st = statSync(path)
    stamp = `${st.size}-${st.mtimeMs}`
  } catch {
    /* ignore */
  }
  return createHash('sha1').update(`${path}|${stamp}|${extra}`).digest('hex').slice(0, 16)
}

export async function probe(path: string): Promise<ProbeResult> {
  const { stdout } = await run(ffprobePath, [
    '-v', 'error',
    '-show_streams',
    '-show_format',
    '-of', 'json',
    path
  ])
  const info = JSON.parse(stdout.toString())
  const streams: Array<Record<string, unknown>> = info.streams || []
  const isImage = IMAGE_EXT.has(extname(path).toLowerCase())
  const v = streams.find((s) => s.codec_type === 'video')
  const a = streams.find((s) => s.codec_type === 'audio')
  let width = Number(v?.width || 0)
  let height = Number(v?.height || 0)
  // Phone videos are often stored sideways with a rotation flag.
  let rotation = 0
  const sd = (v?.side_data_list as Array<Record<string, unknown>> | undefined) || []
  for (const d of sd) if (d.rotation !== undefined) rotation = Number(d.rotation)
  const tags = (v?.tags as Record<string, string> | undefined) || {}
  if (tags.rotate) rotation = Number(tags.rotate)
  if (Math.abs(rotation) % 180 === 90) [width, height] = [height, width]
  const duration = isImage ? 0 : Number(info.format?.duration || v?.duration || a?.duration || 0)
  return {
    duration,
    width,
    height,
    hasAudio: !!a && !isImage,
    hasVideo: !!v,
    videoCodec: v?.codec_name as string | undefined,
    audioCodec: a?.codec_name as string | undefined,
    isImage
  }
}

export function needsProxy(p: ProbeResult, path: string): boolean {
  if (p.isImage) return false
  const ext = extname(path).toLowerCase()
  if (p.hasVideo && p.videoCodec && !PLAYABLE_VIDEO.has(p.videoCodec)) return true
  if (p.hasAudio && p.audioCodec && !PLAYABLE_AUDIO.has(p.audioCodec)) return true
  if (['.avi', '.wmv', '.flv', '.mts', '.m2ts', '.ts', '.3gp'].includes(ext)) return true
  return false
}

/** Make a smooth-playing copy (H.264 540p) for preview. Export always uses the original file. */
export async function makeProxy(path: string, p: ProbeResult, onProgress?: (pct: number) => void): Promise<string> {
  const out = join(cacheDir(), `proxy-${keyFor(path)}.${p.hasVideo ? 'mp4' : 'm4a'}`)
  if (existsSync(out)) return out
  const tmp = out + '.part' + (p.hasVideo ? '.mp4' : '.m4a')
  const args = ['-hide_banner', '-y', '-i', path]
  if (p.hasVideo) args.push('-vf', 'scale=-2:540', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-g', '15', '-pix_fmt', 'yuv420p')
  else args.push('-vn')
  if (p.hasAudio) args.push('-c:a', 'aac', '-b:a', '192k')
  args.push('-progress', 'pipe:1', '-nostats', tmp)
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { windowsHide: true })
    let errText = ''
    proc.stdout.on('data', (d: Buffer) => {
      const m = /out_time_us=(\d+)/.exec(d.toString())
      if (m && onProgress && p.duration > 0) onProgress(Math.min(1, Number(m[1]) / 1e6 / p.duration))
    })
    proc.stderr.on('data', (d: Buffer) => (errText = (errText + d.toString()).slice(-2000)))
    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(errText))))
    proc.on('error', reject)
  })
  renameSync(tmp, out)
  return out
}

/** A filmstrip of small frames, side by side, for the timeline. */
export async function thumbStrip(path: string, p: ProbeResult): Promise<{ path: string; count: number }> {
  const count = p.isImage ? 1 : Math.max(1, Math.min(40, Math.ceil(p.duration / 3)))
  const out = join(cacheDir(), `thumbs-${keyFor(path)}.jpg`)
  if (existsSync(out)) return { path: out, count }
  if (p.isImage) {
    await run(ffmpegPath, ['-hide_banner', '-y', '-i', path, '-vf', 'scale=-2:72', '-frames:v', '1', out])
  } else {
    const rate = count / Math.max(0.1, p.duration)
    await run(ffmpegPath, [
      '-hide_banner', '-y', '-i', path, '-an',
      '-vf', `fps=${rate},scale=128:72:force_original_aspect_ratio=increase,crop=128:72,tile=${count}x1`,
      '-frames:v', '1', '-q:v', '5', out
    ])
  }
  return { path: out, count }
}

/** Loudness peaks (100 per second) for drawing waveforms and for the voice-ducking preview. */
export async function waveform(path: string): Promise<Float32Array> {
  const cached = join(cacheDir(), `wave-${keyFor(path)}.bin`)
  if (existsSync(cached)) {
    const b = readFileSync(cached)
    return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))
  }
  const { stdout } = await run(ffmpegPath, ['-hide_banner', '-i', path, '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', '-'])
  const samples = new Int16Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.byteLength / 2))
  const per = 80
  const peaks = new Float32Array(Math.ceil(samples.length / per))
  for (let i = 0; i < peaks.length; i++) {
    let mx = 0
    const end = Math.min(samples.length, (i + 1) * per)
    for (let j = i * per; j < end; j++) {
      const v = Math.abs(samples[j])
      if (v > mx) mx = v
    }
    peaks[i] = mx / 32768
  }
  writeFileSync(cached, Buffer.from(peaks.buffer))
  return peaks
}

/** Produce a cleaned-up copy of a file's audio (noise removal and/or voice enhancement). */
export async function cleanAudio(path: string, denoise: boolean, enhance: boolean): Promise<string> {
  const key = `${denoise ? 'd' : ''}${enhance ? 'e' : ''}`
  const out = join(cacheDir(), `clean-${keyFor(path, key)}.wav`)
  if (existsSync(out)) return out
  const filters: string[] = []
  if (denoise) filters.push('highpass=f=70', 'afftdn=nr=18:nf=-35:tn=1', 'agate=threshold=0.008:ratio=2:range=0.25:attack=5:release=200')
  if (enhance)
    filters.push(
      'highpass=f=90',
      'equalizer=f=200:t=q:w=1:g=-2',
      'equalizer=f=3500:t=q:w=1.2:g=3',
      'acompressor=threshold=0.08:ratio=3:attack=10:release=150:makeup=2',
      'alimiter=limit=0.97:level=0'
    )
  const tmp = out + '.part.wav'
  await run(ffmpegPath, ['-hide_banner', '-y', '-i', path, '-vn', '-af', filters.join(','), '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', tmp])
  renameSync(tmp, out)
  return out
}

/**
 * Make a backwards copy of part of a file (video only, or sound only). Works in short chunks
 * so long clips don't need huge amounts of memory.
 */
export async function reverseSegment(path: string, start: number, end: number, kind: 'video' | 'audio'): Promise<string> {
  const out = join(cacheDir(), `rev-${keyFor(path, `${kind}-${start.toFixed(3)}-${end.toFixed(3)}`)}.${kind === 'video' ? 'mp4' : 'wav'}`)
  if (existsSync(out)) return out
  const CHUNK = 4
  const parts: string[] = []
  const work = join(cacheDir(), `rev-work-${Date.now()}`)
  mkdirSync(work, { recursive: true })
  try {
    let i = 0
    for (let cs = start; cs < end - 0.01; cs += CHUNK) {
      const len = Math.min(CHUNK, end - cs)
      const part = join(work, `p${String(i++).padStart(5, '0')}.${kind === 'video' ? 'mp4' : 'wav'}`)
      const args = ['-hide_banner', '-y', '-ss', cs.toFixed(4), '-t', len.toFixed(4), '-i', path]
      if (kind === 'video')
        args.push('-an', '-vf', 'reverse', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-g', '10', '-pix_fmt', 'yuv420p')
      else args.push('-vn', '-af', 'areverse', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le')
      args.push(part)
      await run(ffmpegPath, args)
      parts.push(part)
    }
    parts.reverse()
    const list = join(work, 'list.txt')
    writeFileSync(list, parts.map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'))
    const tmp = out + '.part' + (kind === 'video' ? '.mp4' : '.wav')
    await run(ffmpegPath, ['-hide_banner', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', tmp])
    renameSync(tmp, out)
    return out
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
