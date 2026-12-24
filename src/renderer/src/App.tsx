import { useEffect, useState } from 'react'
import { useStore, useTime } from './store'
import { engine } from './engine/preview'
import { TopBar } from './components/TopBar'
import { MediaBin } from './components/MediaBin'
import { Viewer } from './components/Viewer'
import { Timeline } from './components/Timeline'
import { Inspector } from './components/Inspector'
import { EffectsBrowser } from './components/EffectsBrowser'
import { ExportDialog } from './components/ExportDialog'
import { RecordPanel } from './components/RecordPanel'
import { initRecorder } from './recorder'
import { useShortcuts } from './shortcuts'
import { clearAutosave, openProject, restoreAutosave, saveProject, startAutosave } from './projectIO'

export function App(): React.JSX.Element {
  const workspace = useStore((s) => s.workspace)
  const toast = useStore((s) => s.toast)
  const busy = useStore((s) => s.busy)
  const exportOpen = useStore((s) => s.exportOpen)
  const [tlHeight, setTlHeight] = useState(330)
  const [restoreOffer, setRestoreOffer] = useState(false)
  const [closePrompt, setClosePrompt] = useState(false)
  useShortcuts()

  useEffect(() => {
    engine.start()
    startAutosave()
    initRecorder()
    void (async () => {
      const initial = await window.api.initialProject()
      if (initial) await openProject(initial)
      else {
        const json = await window.api.readAutosave()
        if (json && JSON.parse(json).clips?.length) setRestoreOffer(true)
      }
    })()
    window.api.onOpenPath((p) => void openProject(p))
    window.api.onCloseRequested(async () => {
      if (useStore.getState().dirty && useStore.getState().project.clips.length) {
        setClosePrompt(true)
        return
      }
      await clearAutosave()
      await window.api.confirmClose()
    })
    // Dropping files anywhere imports them.
    const over = (e: DragEvent): void => e.preventDefault()
    const drop = (e: DragEvent): void => {
      e.preventDefault()
      if ((e.target as HTMLElement).closest?.('.tl-lane')) return // the timeline handles its own drops
      const files = [...(e.dataTransfer?.files || [])].map((f) => window.api.pathForFile(f)).filter(Boolean)
      if (files.length) void useStore.getState().importPaths(files)
    }
    window.addEventListener('dragover', over)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragover', over)
      window.removeEventListener('drop', drop)
    }
  }, [])

  const startResize = (e: React.MouseEvent): void => {
    const y0 = e.clientY
    const h0 = tlHeight
    const move = (ev: MouseEvent): void => setTlHeight(Math.max(180, Math.min(window.innerHeight - 300, h0 - (ev.clientY - y0))))
    const up = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  return (
    <div className="app" style={{ ['--tl-h' as string]: `${tlHeight}px` }}>
      <TopBar />
      {workspace === 'record' ? (
        <div className="workspace record">
          <div className="panel left">
            <MediaBin />
          </div>
          <RecordPanel />
        </div>
      ) : (
        <div className="workspace">
          <div className="panel left">{workspace === 'effects' ? <EffectsBrowser /> : <MediaBin />}</div>
          <Viewer />
          <div className="panel right">
            <Inspector />
          </div>
        </div>
      )}
      <div className="resizer" onMouseDown={startResize} />
      <Timeline />
      {exportOpen && <ExportDialog />}
      {restoreOffer && (
        <div className="modal-bg">
          <div className="modal" style={{ width: 440 }}>
            <h2>Restore your last session?</h2>
            <div className="body hint">The editor closed before your latest changes were saved. You can pick up where you left off.</div>
            <div className="foot">
              <button
                onClick={() => {
                  setRestoreOffer(false)
                  void clearAutosave()
                }}
              >
                Start fresh
              </button>
              <button
                className="primary"
                onClick={async () => {
                  setRestoreOffer(false)
                  await restoreAutosave()
                  useTime.setState({ t: 0 })
                }}
              >
                Restore
              </button>
            </div>
          </div>
        </div>
      )}
      {closePrompt && (
        <div className="modal-bg">
          <div className="modal" style={{ width: 440 }}>
            <h2>Save your project before closing?</h2>
            <div className="body hint">If you don't save, your latest changes will be lost.</div>
            <div className="foot">
              <button onClick={() => setClosePrompt(false)}>Cancel</button>
              <button
                onClick={async () => {
                  await clearAutosave()
                  await window.api.confirmClose()
                }}
              >
                Don't save
              </button>
              <button
                className="primary"
                onClick={async () => {
                  if (await saveProject()) await window.api.confirmClose()
                  else setClosePrompt(false)
                }}
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}
      {toast && <div className="toast">{toast}</div>}
      {busy && (
        <div className="busy">
          <div>{busy}</div>
        </div>
      )}
    </div>
  )
}
