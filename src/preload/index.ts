import { contextBridge, ipcRenderer, webUtils } from 'electron'

const api = {
  initialProject: (): Promise<string | null> => ipcRenderer.invoke('app:initialProject'),
  confirmClose: (): Promise<void> => ipcRenderer.invoke('app:confirmClose'),
  onCloseRequested: (cb: () => void) => ipcRenderer.on('app:closeRequested', () => cb()),
  onOpenPath: (cb: (p: string) => void) => ipcRenderer.on('project:openPath', (_e, p) => cb(p)),
  importDialog: (): Promise<string[]> => ipcRenderer.invoke('dialog:importMedia'),
  analyze: (path: string) => ipcRenderer.invoke('media:analyze', path),
  onMediaProgress: (cb: (d: { path: string; pct: number }) => void) => ipcRenderer.on('media:progress', (_e, d) => cb(d)),
  waveform: (path: string): Promise<ArrayBuffer> => ipcRenderer.invoke('media:waveform', path),
  reverse: (path: string, start: number, end: number, kind: 'video' | 'audio'): Promise<string> =>
    ipcRenderer.invoke('media:reverse', path, start, end, kind),
  cleanAudio: (path: string, denoise: boolean, enhance: boolean): Promise<string> =>
    ipcRenderer.invoke('audio:clean', path, denoise, enhance),
  saveProject: (json: string, path: string | null, saveAs: boolean): Promise<string | null> =>
    ipcRenderer.invoke('project:save', json, path, saveAs),
  openProject: (path?: string): Promise<{ path: string; json: string } | null> => ipcRenderer.invoke('project:open', path),
  autosave: (json: string): Promise<void> => ipcRenderer.invoke('project:autosave', json),
  readAutosave: (): Promise<string | null> => ipcRenderer.invoke('project:readAutosave'),
  exists: (path: string): Promise<boolean> => ipcRenderer.invoke('fs:exists', path),
  locateFile: (name: string): Promise<string | null> => ipcRenderer.invoke('dialog:locateFile', name),
  chooseExportFile: (name: string): Promise<string | null> => ipcRenderer.invoke('export:chooseFile', name),
  writeImage: (name: string, data: ArrayBuffer): Promise<string> => ipcRenderer.invoke('export:writeImage', name, data),
  startExport: (req: unknown): Promise<{ ok: boolean; error?: string; canceled?: boolean }> => ipcRenderer.invoke('export:start', req),
  cancelExport: (): Promise<void> => ipcRenderer.invoke('export:cancel'),
  onExportProgress: (cb: (pct: number) => void) => {
    ipcRenderer.removeAllListeners('export:progress')
    ipcRenderer.on('export:progress', (_e, p) => cb(p))
  },
  showItem: (path: string): Promise<void> => ipcRenderer.invoke('shell:showItem', path),
  pathForFile: (f: File): string => webUtils.getPathForFile(f),
  rec: {
    probe: (force?: boolean) => ipcRenderer.invoke('rec:probe', force),
    selectArea: () => ipcRenderer.invoke('rec:selectArea'),
    begin: (settings: unknown) => ipcRenderer.invoke('rec:begin', settings),
    startVideo: () => ipcRenderer.invoke('rec:startVideo'),
    stopVideo: () => ipcRenderer.invoke('rec:stopVideo'),
    audioChunk: (seg: number, kind: 'mic' | 'desk', data: ArrayBuffer): Promise<string> => ipcRenderer.invoke('rec:audioChunk', seg, kind, data),
    barState: (state: unknown) => ipcRenderer.invoke('rec:barState', state),
    end: () => ipcRenderer.invoke('rec:end'),
    finish: (segs: unknown) => ipcRenderer.invoke('rec:finish', segs),
    openFolder: () => ipcRenderer.invoke('rec:openFolder'),
    benchmark: (req: { displayId: number; fps: number; quality: string }) => ipcRenderer.invoke('rec:benchmark', req),
    lastBench: () => ipcRenderer.invoke('rec:lastBench'),
    onStats: (cb: (s: unknown) => void) => {
      ipcRenderer.removeAllListeners('rec:stats')
      ipcRenderer.on('rec:stats', (_e, s) => cb(s))
    },
    onNotice: (cb: (msg: string) => void) => {
      ipcRenderer.removeAllListeners('rec:notice')
      ipcRenderer.on('rec:notice', (_e, m) => cb(m))
    },
    onHotkey: (cb: (what: 'toggle' | 'pause' | 'stop') => void) => {
      ipcRenderer.removeAllListeners('rec:hotkey')
      ipcRenderer.on('rec:hotkey', (_e, w) => cb(w))
    },
    onVideoStopped: (cb: (d: { error: string; path: string; segment: number; final?: boolean }) => void) => {
      ipcRenderer.removeAllListeners('rec:videoStopped')
      ipcRenderer.on('rec:videoStopped', (_e, d) => cb(d))
    }
  },
  platform: process.platform
}

contextBridge.exposeInMainWorld('api', api)
export type Api = typeof api
