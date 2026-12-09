// Diagnostic for Windows build machines: which screen-capture methods and encoders work here.
// Never fails the build (CI machines often have no GPU or no interactive desktop).
import { spawnSync } from 'node:child_process'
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
