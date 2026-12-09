// Screen recorder check: records two short segments with FFmpeg (test pattern instead of a real
// screen), joins them with separate mic / desktop sound, and verifies the final MP4. Run with: npm test
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import {
  StartEstimator,
  buildFinishPlan,
  captureInput,
  concatListText,
  encodeArgs,
  physicalArea,
  recordArgs,
  type CaptureOptions,
  type RecordedSegment
} from '../src/main/recordPlan.ts'

const require = createRequire(import.meta.url)
const ffmpeg: string = require('ffmpeg-static')
const ffprobe: string = require('ffprobe-static').path
const dir = mkdtempSync(join(tmpdir(), 'eve-rec-'))
let failures = 0
const check = (ok: boolean, msg: string): void => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`)
  if (!ok) failures++
}

// --- argument shapes for Windows paths
const win: CaptureOptions = { backend: 'ddagrab', area: { outputIdx: 1, x: 100, y: 50, w: 1281, h: 721 }, fps: 60, quality: 'high', encoder: 'nvenc', drawMouse: true }
const inp = captureInput(win).join(' ')
check(inp.includes('ddagrab=output_idx=1:framerate=60:draw_mouse=1:video_size=1280x720:offset_x=100:offset_y=50'), 'ddagrab input uses even size and offsets')
check(!encodeArgs('nvenc', 'high', 60, true).includes('-vf'), 'NVIDIA encoder takes GPU frames directly')
check(encodeArgs('x264', 'high', 60, true).join(' ').includes('hwdownload,format=bgra'), 'processor encoder downloads GPU frames')
check(encodeArgs('qsv', 'high', 60, true).join(' ').includes('hwmap=derive_device=qsv'), 'Intel encoder maps GPU frames')
const pa = physicalArea({ x: 10, y: 10, w: 801, h: 451 }, 1.5, 1920, 1080)
check(pa.x === 15 && pa.y === 15 && pa.w % 2 === 0 && pa.h % 2 === 0 && pa.w === 1202, `scaled area ${JSON.stringify(pa)}`)
const est = new StartEstimator()
est.report(10_500, 400_000)
est.report(10_620, 500_000)
check(Math.abs(est.best - 10_100) < 1, 'start time estimate picks the earliest consistent value')

// --- record two segments from a test pattern, as the app does
async function recordSegment(i: number, seconds: number): Promise<string> {
  const out = join(dir, `seg-${i}.mkv`)
  const opts: CaptureOptions = { backend: 'test', area: { outputIdx: 0, x: 0, y: 0, w: 640, h: 360 }, fps: 30, quality: 'medium', encoder: 'x264', drawMouse: true }
  const p = spawn(ffmpeg, recordArgs(opts, out))
  const e = new StartEstimator()
  let started = 0
  p.stdout.on('data', (d: Buffer) => {
    const m = /out_time_us=(\d+)/.exec(d.toString())
    if (m) e.report(Date.now(), Number(m[1]))
    if (e.ready && !started) started = Date.now()
  })
  await new Promise((r) => setTimeout(r, seconds * 1000 + 600))
  p.stdin.write('q')
  const code = await new Promise((r) => p.on('close', r))
  check(code === 0 && e.ready, `segment ${i} recorded (exit ${code})`)
  return out
}

const segA = await recordSegment(0, 1.5)
const segB = await recordSegment(1, 1.0)

const dur = (f: string): number =>
  parseFloat(execFileSync(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', f]).toString())

// Sound files like the app writes (Matroska/WebM with float PCM): a tone in the mic, noise on the desktop.
const mkAudio = (name: string, src: string, d: number): string => {
  const f = join(dir, name)
  execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `${src}:d=${d}`, '-ac', '2', '-ar', '48000', '-c:a', 'pcm_f32le', '-f', 'matroska', f])
  return f
}
const segs: RecordedSegment[] = [
  { video: segA, duration: dur(segA), mic: mkAudio('m0.webm', 'sine=f=440:r=48000', 3), micOffset: 0.5, desk: mkAudio('d0.webm', 'anoisesrc=a=0.1:r=48000', 3), deskOffset: -0.2 },
  { video: segB, duration: dur(segB), desk: mkAudio('d1.webm', 'anoisesrc=a=0.1:r=48000', 3), deskOffset: 0.05 } // no mic in this part
]
const list = join(dir, 'list.txt')
writeFileSync(list, concatListText(segs.map((s) => s.video)))
const out = join(dir, 'final.mp4')
const plan = buildFinishPlan(segs, list, out)
execFileSync(ffmpeg, plan.args, { stdio: 'inherit' })

const info = JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', out]).toString())
const v = info.streams.filter((s: { codec_type: string }) => s.codec_type === 'video')
const a = info.streams.filter((s: { codec_type: string }) => s.codec_type === 'audio')
check(v.length === 1 && a.length === 3, `final file has 1 video + 3 sound tracks (got ${v.length} + ${a.length})`)
check(plan.audioTracks.join(',') === 'mix,mic,desk', 'track order: mixed, microphone, desktop')
const total = segs[0].duration + segs[1].duration
const fd = parseFloat(info.format.duration)
check(Math.abs(fd - total) < 0.25, `final length ${fd.toFixed(2)}s matches recorded ${total.toFixed(2)}s`)
for (const s of a) {
  const d = parseFloat(s.duration)
  check(Math.abs(d - total) < 0.25, `sound track "${s.tags?.handler_name || s.tags?.title}" is ${d.toFixed(2)}s`)
}

// The mic started 0.5 s after the video, so the mic track must begin with ~0.5 s of silence.
const { spawnSync } = await import('node:child_process')
const r = spawnSync(ffmpeg, ['-hide_banner', '-i', out, '-map', '0:a:1', '-af', 'silencedetect=n=-50dB:d=0.2', '-f', 'null', '-'], { encoding: 'utf8' })
const log = r.stderr
const firstEnd = /silence_end: ([\d.]+)/.exec(log)
check(!!firstEnd && Math.abs(Number(firstEnd[1]) - 0.5) < 0.08, `mic sound starts at ${firstEnd?.[1]}s (expected 0.5s)`)
const lastStart = [...log.matchAll(/silence_start: ([\d.]+)/g)].map((m) => Number(m[1])).pop()
check(lastStart !== undefined && Math.abs(lastStart - segs[0].duration) < 0.1, `mic goes quiet where the mic-less part starts (${lastStart?.toFixed(2)}s)`)

console.log(failures ? `\n${failures} check(s) failed` : '\nAll recorder checks passed')
process.exit(failures ? 1 : 0)
