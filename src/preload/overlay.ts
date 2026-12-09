// Bridge for the small recording widgets (REC panel, area outline, area picker).
import { contextBridge, ipcRenderer } from 'electron'

const overlay = {
  on: (channel: 'overlay:init' | 'overlay:state' | 'overlay:hotkeys', cb: (data: unknown) => void) =>
    ipcRenderer.on(channel, (_e, d) => cb(d)),
  action: (what: 'pause' | 'stop') => ipcRenderer.send('overlay:action', what),
  selected: (rect: { x: number; y: number; w: number; h: number } | null) => ipcRenderer.send('overlay:selected', rect)
}

contextBridge.exposeInMainWorld('overlay', overlay)
export type OverlayApi = typeof overlay
