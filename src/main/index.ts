import { app, BrowserWindow, dialog, ipcMain, protocol, shell, Menu } from 'electron'
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { basename, extname, join } from 'path'
import { Readable } from 'stream'
import type { ChildProcess } from 'child_process'
import { probe, needsProxy, makeProxy, thumbStrip, waveform, cleanAudio, cacheDir, reverseSegment } from './media'
import { buildExportPlan } from './exportPlan'
import { setupRecorder } from './recorder'
import { spawnFfmpeg } from './ffmpeg'
import type { ExportRequest } from '../shared/types'

protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true, bypassCSP: true } }
])

let win: BrowserWindow | null = null
let exportProc: ChildProcess | null = null
let allowClose = false

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/webm',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.opus': 'audio/ogg',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp'
}

function registerMediaProtocol(): void {
  // Streams local files to the player with support for seeking (HTTP range requests).
  protocol.handle('media', async (req) => {
    const url = new URL(req.url)
    const filePath = decodeURIComponent(url.pathname.slice(1))
    if (!existsSync(filePath)) return new Response('not found', { status: 404 })
    const size = statSync(filePath).size
    const type = MIME[extname(filePath).toLowerCase()] || 'application/octet-stream'
    const headers: Record<string, string> = {
      'Content-Type': type,
      'Accept-Ranges': 'bytes',
      'Access-Control-Allow-Origin': '*'
    }
    const range = req.headers.get('range')
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range)
      let start = m && m[1] ? parseInt(m[1], 10) : 0
      let end = m && m[2] ? parseInt(m[2], 10) : size - 1
      if (!m || !m[1]) {
        // suffix range
        if (m && m[2]) {
          start = Math.max(0, size - parseInt(m[2], 10))
          end = size - 1
        }
      }
      end = Math.min(end, size - 1)
      if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
      const stream = Readable.toWeb(createReadStream(filePath, { start, end })) as ReadableStream
      return new Response(stream, {
        status: 206,
        headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1) }
      })
    }
    const stream = Readable.toWeb(createReadStream(filePath)) as ReadableStream
    return new Response(stream, { status: 200, headers: { ...headers, 'Content-Length': String(size) } })
  })
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1500,
    height: 920,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#16171b',
    title: 'Easy Video Editor',
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      backgroundThrottling: false
    }
  })
  Menu.setApplicationMenu(null)
  win.once('ready-to-show', () => {
    win?.maximize()
    win?.show()
  })
  win.on('close', (e) => {
    if (allowClose) return
    e.preventDefault()
    win?.webContents.send('app:closeRequested')
  })
  if (process.env['ELECTRON_RENDERER_URL']) win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  else win.loadFile(join(__dirname, '../renderer/index.html'))
}

function projectArg(argv: string[]): string | null {
  const f = argv.find((a) => a.toLowerCase().endsWith('.evproj') && existsSync(a))
  return f || null
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) app.quit()
app.on('second-instance', (_e, argv) => {
  if (win) {
    if (win.isMinimized()) win.restore()
    win.focus()
    const f = projectArg(argv)
    if (f) win.webContents.send('project:openPath', f)
  }
})

app.whenReady().then(() => {
  registerMediaProtocol()

  ipcMain.handle('app:initialProject', () => projectArg(process.argv))
  ipcMain.handle('app:confirmClose', () => {
    allowClose = true
    win?.close()
  })

  ipcMain.handle('dialog:importMedia', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Import media',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Media', extensions: ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'wmv', 'flv', 'mts', 'm2ts', 'ts', '3gp', 'mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus', 'png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] },
        { name: 'All files', extensions: ['*'] }
      ]
    })
    return r.canceled ? [] : r.filePaths
  })

  ipcMain.handle('media:analyze', async (_e, path: string) => {
    const info = await probe(path)
    let playPath = path
    if (needsProxy(info, path)) {
      playPath = await makeProxy(path, info, (pct) => win?.webContents.send('media:progress', { path, pct }))
    }
    let thumbs: { path: string; count: number } | null = null
    if (info.hasVideo) {
      try {
        thumbs = await thumbStrip(path, info)
      } catch {
        thumbs = null
      }
    }
    return { info, playPath, thumbs, name: basename(path) }
  })

  ipcMain.handle('media:waveform', async (_e, path: string) => {
    const peaks = await waveform(path)
    return peaks.buffer
  })

  ipcMain.handle('media:reverse', (_e, path: string, start: number, end: number, kind: 'video' | 'audio') => reverseSegment(path, start, end, kind))
  ipcMain.handle('audio:clean', (_e, path: string, denoise: boolean, enhance: boolean) => cleanAudio(path, denoise, enhance))

  ipcMain.handle('project:save', async (_e, json: string, path: string | null, saveAs: boolean) => {
    let target = path
    if (!target || saveAs) {
      const r = await dialog.showSaveDialog(win!, {
        title: 'Save project',
        defaultPath: target || 'My Video.evproj',
        filters: [{ name: 'Easy Video Editor Project', extensions: ['evproj'] }]
      })
      if (r.canceled || !r.filePath) return null
      target = r.filePath
    }
    writeFileSync(target, json, 'utf8')
    return target
  })

  ipcMain.handle('project:open', async (_e, path?: string) => {
    let target = path
    if (!target) {
      const r = await dialog.showOpenDialog(win!, {
        title: 'Open project',
        properties: ['openFile'],
        filters: [{ name: 'Easy Video Editor Project', extensions: ['evproj'] }]
      })
      if (r.canceled || !r.filePaths[0]) return null
      target = r.filePaths[0]
    }
    return { path: target, json: readFileSync(target, 'utf8') }
  })

  ipcMain.handle('project:autosave', (_e, json: string) => {
    writeFileSync(join(app.getPath('userData'), 'autosave.evproj'), json, 'utf8')
  })
  ipcMain.handle('project:readAutosave', () => {
    const f = join(app.getPath('userData'), 'autosave.evproj')
    return existsSync(f) ? readFileSync(f, 'utf8') : null
  })

  ipcMain.handle('fs:exists', (_e, path: string) => existsSync(path))

  ipcMain.handle('dialog:locateFile', async (_e, name: string) => {
    const r = await dialog.showOpenDialog(win!, { title: `Find missing file: ${name}`, properties: ['openFile'] })
    return r.canceled ? null : r.filePaths[0]
  })

  ipcMain.handle('export:chooseFile', async (_e, defaultName: string) => {
    const r = await dialog.showSaveDialog(win!, {
      title: 'Export video',
      defaultPath: join(app.getPath('videos'), defaultName),
      filters: [{ name: 'MP4 video', extensions: ['mp4'] }]
    })
    return r.canceled ? null : r.filePath
  })

  ipcMain.handle('export:writeImage', (_e, name: string, data: ArrayBuffer) => {
    const dir = join(cacheDir(), 'export-text')
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    const p = join(dir, `${name}.png`)
    writeFileSync(p, Buffer.from(data))
    return p
  })

  ipcMain.handle('export:start', async (_e, req: ExportRequest) => {
    const plan = buildExportPlan(req)
    const script = join(cacheDir(), 'export-graph.txt')
    writeFileSync(script, plan.filterGraph, 'utf8')
    const args = [
      '-hide_banner', '-y',
      ...plan.inputArgs,
      '-filter_complex_script', script,
      ...plan.outputArgs,
      '-progress', 'pipe:1', '-nostats',
      req.settings.outputPath
    ]
    return new Promise<{ ok: boolean; error?: string; canceled?: boolean }>((resolve) => {
      const proc = spawnFfmpeg(args)
      exportProc = proc
      let errText = ''
      let canceled = false
      proc.stdout?.on('data', (d: Buffer) => {
        const m = /out_time_us=(\d+)/.exec(d.toString())
        if (m) win?.webContents.send('export:progress', Math.min(1, Number(m[1]) / 1e6 / plan.duration))
      })
      proc.stderr?.on('data', (d: Buffer) => (errText = (errText + d.toString()).slice(-4000)))
      proc.on('close', (code) => {
        exportProc = null
        if (canceled) resolve({ ok: false, canceled: true })
        else if (code === 0) resolve({ ok: true })
        else resolve({ ok: false, error: errText.slice(-1500) })
      })
      proc.on('error', (err) => resolve({ ok: false, error: String(err) }))
      ;(proc as ChildProcess & { markCanceled?: () => void }).markCanceled = () => (canceled = true)
    })
  })

  ipcMain.handle('export:cancel', () => {
    if (exportProc) {
      ;(exportProc as ChildProcess & { markCanceled?: () => void }).markCanceled?.()
      exportProc.kill()
    }
  })

  ipcMain.handle('shell:showItem', (_e, path: string) => shell.showItemInFolder(path))

  createWindow()
  setupRecorder(win!)
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  exportProc?.kill()
  if (process.platform !== 'darwin') app.quit()
})
