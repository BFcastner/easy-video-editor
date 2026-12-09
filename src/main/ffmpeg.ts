// Locating and running the bundled FFmpeg / FFprobe binaries.
import { spawn, type ChildProcess } from 'child_process'
import ffmpegStatic from 'ffmpeg-static'
import ffprobeStatic from 'ffprobe-static'

function unpacked(p: string): string {
  // Inside the installed app, binaries live in app.asar.unpacked.
  return p.replace('app.asar', 'app.asar.unpacked')
}

export const ffmpegPath: string = unpacked(ffmpegStatic as unknown as string)
export const ffprobePath: string = unpacked(ffprobeStatic.path)

export function run(bin: string, args: string[]): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { windowsHide: true })
    const out: Buffer[] = []
    let err = ''
    p.stdout.on('data', (d: Buffer) => out.push(d))
    p.stderr.on('data', (d: Buffer) => {
      err += d.toString()
      if (err.length > 20000) err = err.slice(-20000)
    })
    p.on('error', reject)
    p.on('close', (code) => {
      if (code === 0) resolve({ stdout: Buffer.concat(out), stderr: err })
      else reject(new Error(`${bin.split(/[\\/]/).pop()} failed (${code}): ${err.slice(-1500)}`))
    })
  })
}

export function spawnFfmpeg(args: string[]): ChildProcess {
  return spawn(ffmpegPath, args, { windowsHide: true })
}
