// End-to-end check of the export engine: builds sample media, exports a project that uses
// every feature, and verifies the result with ffprobe. Run with: npm test
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { buildExportPlan } from '../src/main/exportPlan.ts'
import {
  defaultAudio,
  defaultEffects,
  defaultVisual,
  noTransition,
  type Clip,
  type Project
} from '../src/shared/types.ts'

const require = createRequire(import.meta.url)
const ffmpeg: string = require('ffmpeg-static')
const ffprobe: string = require('ffprobe-static').path

const dir = mkdtempSync(join(tmpdir(), 'eve-test-'))
const run = (args: string[]): void => {
  execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' })
}
const vid = join(dir, 'clip.mp4')
const vid2 = join(dir, 'clip2.mp4')
const img = join(dir, 'pic.png')
const mus = join(dir, 'music.mp3')
const txt = join(dir, 'text.png')
run(['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=6', '-f', 'lavfi', '-i', 'sine=f=440:d=6', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', vid])
run(['-f', 'lavfi', '-i', 'testsrc=s=720x1280:r=25:d=4', '-c:v', 'libx264', vid2])
run(['-f', 'lavfi', '-i', 'color=c=red:s=400x300', '-frames:v', '1', img])
run(['-f', 'lavfi', '-i', 'sine=f=220:d=12', '-c:a', 'libmp3lame', mus])
const rev = join(dir, 'rev.mp4')
const revA = join(dir, 'rev.wav')
run(['-i', vid, '-an', '-vf', 'reverse', '-c:v', 'libx264', rev])
run(['-i', vid, '-vn', '-af', 'areverse', revA])
run(['-f', 'lavfi', '-i', 'color=c=white@0.0:s=1920x1080,format=rgba,drawbox=x=100:y=900:w=600:h=80:color=yellow@1:t=fill', '-frames:v', '1', txt])

let id = 0
const clip = (c: Partial<Clip> & Pick<Clip, 'trackId' | 'type' | 'start' | 'in' | 'out'>): Clip => ({
  id: `c${id++}`,
  name: 'x',
  transIn: noTransition(),
  transOut: noTransition(),
  ...c
})

const project: Project = {
  version: 1,
  name: 'test',
  format: 'landscape',
  magnetic: true,
  markers: [],
  ducking: { enabled: true, amount: 0.7 },
  tracks: [
    { id: 'tx', name: 'Text', kind: 'video', role: 'text', muted: false, solo: false, hidden: false, volume: 1 },
    { id: 'ov', name: 'Overlay', kind: 'video', role: 'overlay', muted: false, solo: false, hidden: false, volume: 1 },
    { id: 'mn', name: 'Main', kind: 'video', role: 'main', muted: false, solo: false, hidden: false, volume: 1 },
    { id: 'ca', name: 'Clip sound', kind: 'audio', role: 'clip', muted: false, solo: false, hidden: false, volume: 1 },
    { id: 'vo', name: 'Voice', kind: 'audio', role: 'voice', muted: false, solo: false, hidden: false, volume: 1 },
    { id: 'mu', name: 'Music', kind: 'audio', role: 'music', muted: false, solo: false, hidden: false, volume: 0.8 }
  ],
  media: [
    { id: 'm1', name: 'clip', path: vid, playPath: vid, type: 'video', duration: 6, width: 1280, height: 720, hasAudio: true, hasVideo: true },
    { id: 'm2', name: 'clip2', path: vid2, playPath: vid2, type: 'video', duration: 4, width: 720, height: 1280, hasAudio: false, hasVideo: true },
    { id: 'm3', name: 'pic', path: img, playPath: img, type: 'image', duration: 0, width: 400, height: 300, hasAudio: false, hasVideo: true },
    { id: 'm4', name: 'music', path: mus, playPath: mus, type: 'audio', duration: 12, width: 0, height: 0, hasAudio: true, hasVideo: false }
  ],
  clips: [
    clip({ trackId: 'mn', type: 'video', mediaId: 'm1', start: 0, in: 0, out: 3, visual: defaultVisual(), effects: { ...defaultEffects(), zoom: 1.3, zoomX: 0.3 }, transIn: { type: 'fade', duration: 0.5 } }),
    clip({ trackId: 'mn', type: 'video', mediaId: 'm2', start: 3, in: 0.5, out: 3.5, visual: { ...defaultVisual(), fit: 'blur' }, effects: { ...defaultEffects(), zoomAnimate: true, shake: 40, grayscale: true }, transIn: { type: 'cross', duration: 0.5 } }),
    clip({ trackId: 'mn', type: 'image', mediaId: 'm3', start: 6, in: 0, out: 2, visual: { ...defaultVisual(), fit: 'fill' }, effects: { ...defaultEffects(), brightness: 30, contrast: 120, saturation: 140, blur: 4 }, transOut: { type: 'fade', duration: 0.5 } }),
    clip({ trackId: 'ov', type: 'video', mediaId: 'm1', start: 1, in: 2, out: 5, speed: 0.5, reverse: { path: rev, srcIn: 0, srcOut: 6 }, visual: { ...defaultVisual(), x: 0.8, y: 0.2, scale: 0.3, opacity: 0.9 }, effects: defaultEffects() }),
    clip({ trackId: 'ov', type: 'blur', start: 5, in: 0, out: 2, blurBox: { x: 0.5, y: 0.5, w: 0.3, h: 0.2, amount: 20 } }),
    clip({ trackId: 'tx', type: 'text', start: 0.5, in: 0, out: 4, transIn: { type: 'fade', duration: 0.3 }, transOut: { type: 'fade', duration: 0.3 } }),
    clip({ trackId: 'ca', type: 'audio', mediaId: 'm1', start: 0, in: 0, out: 3, audio: { ...defaultAudio(), fadeOut: 0.5 } }),
    clip({ trackId: 'vo', type: 'audio', mediaId: 'm1', start: 4, in: 1, out: 5, speed: 2, audio: defaultAudio() }),
    clip({ trackId: 'ca', type: 'audio', mediaId: 'm1', start: 3, in: 1, out: 3, speed: 0.25, reverse: { path: revA, srcIn: 0, srcOut: 6 }, audio: defaultAudio() }),
    clip({ trackId: 'mu', type: 'audio', mediaId: 'm4', start: 0, in: 0, out: 8, audio: { ...defaultAudio(), fadeIn: 1, fadeOut: 2 } })
  ]
}

const textId = project.clips.find((c) => c.type === 'text')!.id
for (const [format, height] of [['landscape', 720], ['portrait', 1080]] as const) {
  const out = join(dir, `out-${format}.mp4`)
  const plan = buildExportPlan({
    project,
    textImages: { [textId]: txt },
    settings: { outputPath: out, format, height, fps: 30, quality: 'good', normalizeLoudness: true }
  })
  const script = join(dir, `graph-${format}.txt`)
  writeFileSync(script, plan.filterGraph)
  run([...plan.inputArgs, '-filter_complex_script', script, ...plan.outputArgs, out])
  if (!existsSync(out)) throw new Error('no output')
  const info = JSON.parse(
    execFileSync(ffprobe, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', out]).toString()
  )
  const dur = Number(info.format.duration)
  const v = info.streams.find((s: { codec_type: string }) => s.codec_type === 'video')
  const a = info.streams.find((s: { codec_type: string }) => s.codec_type === 'audio')
  console.log(format, 'duration', dur, 'video', v.width, 'x', v.height, 'audio', !!a)
  if (Math.abs(dur - plan.duration) > 0.2) throw new Error(`duration ${dur} != ${plan.duration}`)
  if (!a) throw new Error('missing audio')
  const expectW = format === 'landscape' ? 1280 : 1080
  if (v.width !== expectW) throw new Error('wrong size')
  // Save a frame for visual inspection.
  run(['-ss', '1.5', '-i', out, '-frames:v', '1', join(dir, `frame-${format}.png`)])
}
console.log('OK', dir)
