// Diagnostic for Windows build machines: which screen-capture methods and encoders work here.
// Never fails the build (CI machines often have no GPU or no interactive desktop).
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { ENCODER_ORDER, probeArgs, type Backend, type CaptureOptions } from '../src/main/recordPlan.ts'

const require = createRequire(import.meta.url)
const ffmpeg: string = require('ffmpeg-static')

const dda = spawnSync(ffmpeg, ['-hide_banner', '-v', 'verbose', '-f', 'lavfi', '-i', 'ddagrab=output_idx=0:framerate=10', '-frames:v', '1', '-f', 'null', '-'], { encoding: 'utf8', timeout: 15000 })
console.log('ddagrab output 0:', /Opened dxgi output.*/.exec(dda.stderr)?.[0] || dda.stderr.trim().split('\n').slice(-3).join(' | '))

for (const backend of ['ddagrab', 'gdigrab'] as Backend[]) {
  for (const encoder of ENCODER_ORDER) {
    const o: CaptureOptions = { backend, area: { outputIdx: 0, x: 0, y: 0, w: 640, h: 360 }, fps: 30, quality: 'medium', encoder, drawMouse: true }
    const r = spawnSync(ffmpeg, probeArgs(o), { encoding: 'utf8', timeout: 20000 })
    const msg = r.status === 0 ? 'works' : `no (${r.stderr.trim().split('\n').slice(-2).join(' | ').slice(0, 200)})`
    console.log(`${backend.padEnd(8)} ${encoder.padEnd(7)} ${msg}`)
  }
}

// Newer FFmpeg (Windows Graphics Capture), shipped with the app for smooth capture and game mode.
const rec = 'vendor/ffmpeg-rec/ffmpeg.exe'
if (existsSync(rec)) {
  const v = spawnSync(rec, ['-hide_banner', '-version'], { encoding: 'utf8' })
  console.log('recording ffmpeg:', v.stdout.split('\n')[0])
  // Raw capture variants, with the full error, to see what this machine supports.
  for (const src of ['gfxcapture=monitor_idx=0', 'gfxcapture=monitor_idx=0:width=640:height=360', 'gfxcapture=monitor_idx=0,hwdownload,format=bgra']) {
    const r = spawnSync(rec, ['-hide_banner', '-v', 'verbose', '-filter_complex', `${src}[v]`, '-map', '[v]', '-frames:v', '3', '-fps_mode', 'passthrough', '-f', 'null', '-'], { encoding: 'utf8', timeout: 20000 })
    console.log(`--- ${src}: exit ${r.status}\n${r.stderr.trim().split('\n').filter((l) => !/^\s*(lib|built|configuration|Copyright)/.test(l)).slice(-14).join('\n')}`)
  }
  for (const encoder of ENCODER_ORDER) {
    const o: CaptureOptions = { backend: 'wgc', area: { outputIdx: 0, x: 0, y: 0, w: 640, h: 360, monitorIdx: 0 }, fps: 30, quality: 'medium', encoder, drawMouse: true }
    const r = spawnSync(rec, probeArgs(o), { encoding: 'utf8', timeout: 20000 })
    const msg = r.status === 0 ? 'works' : `no (${r.stderr.trim().split('\n').slice(-2).join(' | ').slice(0, 200)})`
    console.log(`wgc      ${encoder.padEnd(7)} ${msg}`)
  }
} else console.log('recording ffmpeg: not downloaded')

// Windows helpers used by game mode (which window is in front, its monitor) and GPU priority.
;(globalThis as unknown as { require: NodeRequire }).require = require
const w32 = await import('../src/main/win32.ts')
console.log('win32 helpers load:', w32.win32Available())
const fg = w32.foregroundWindow()
console.log('foreground window:', fg, JSON.stringify(w32.windowInfo(fg)))
console.log('monitor at 0,0:', w32.monitorAt(0, 0))
console.log('GPU priority raised for this process:', w32.raiseGpuPriority(process.pid))
