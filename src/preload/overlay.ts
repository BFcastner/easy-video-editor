// Bridge for the small recording widgets (REC panel, area outline, area picker, drawing layer).
import { contextBridge, ipcRenderer } from 'electron'

type Channel = 'overlay:init' | 'overlay:state' | 'overlay:hotkeys' | 'overlay:stats' | 'overlay:draw' | 'overlay:drawCmd'

const overlay = {
  on: (channel: Channel, cb: (data: unknown) => void) => ipcRenderer.on(channel, (_e, d) => cb(d)),
  action: (what: 'pause' | 'stop' | 'draw') => ipcRenderer.send('overlay:action', what),
  selected: (rect: { x: number; y: number; w: number; h: number } | null) => ipcRenderer.send('overlay:selected', rect),
  drawSet: (patch: Record<string, unknown>) => ipcRenderer.send('overlay:drawSet', patch),
  benchFps: (fps: number) => ipcRenderer.send('overlay:benchFps', fps)
}

contextBridge.exposeInMainWorld('overlay', overlay)
export type OverlayApi = typeof overlay
