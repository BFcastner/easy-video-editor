import { useState } from 'react'
import { useStore } from '../store'
import { newProjectAction, openProject, saveProject } from '../projectIO'
import { SHORTCUTS } from '../shortcuts'
import type { Workspace } from '../store'

const TABS: { id: Workspace; label: string }[] = [
  { id: 'video', label: 'Video' },
  { id: 'audio', label: 'Audio' },
  { id: 'effects', label: 'Effects' },
  { id: 'record', label: 'Record' }
]

export function TopBar(): React.JSX.Element {
  const workspace = useStore((s) => s.workspace)
  const setWorkspace = useStore((s) => s.setWorkspace)
  const name = useStore((s) => s.project.name)
  const dirty = useStore((s) => s.dirty)
  const format = useStore((s) => s.project.format)
  const setFormat = useStore((s) => s.setFormat)
  const canUndo = useStore((s) => s.past.length > 0)
  const canRedo = useStore((s) => s.future.length > 0)
  const undo = useStore((s) => s.undo)
  const redo = useStore((s) => s.redo)
  const hasClips = useStore((s) => s.project.clips.length > 0)
  const setExportOpen = useStore((s) => s.setExportOpen)
  const [menu, setMenu] = useState(false)
  const [help, setHelp] = useState(false)

  return (
    <div className="topbar">
      <div className="brand">
        <div className="dot" /> Easy Video Editor
      </div>
      <div style={{ position: 'relative' }}>
        <button className="ghost" onClick={() => setMenu(!menu)}>
          File ▾
        </button>
        {menu && (
          <div
            style={{ position: 'absolute', top: 34, left: 0, background: 'var(--panel2)', border: '1px solid var(--line)', borderRadius: 8, padding: 6, zIndex: 40, width: 220, display: 'flex', flexDirection: 'column', gap: 2 }}
            onMouseLeave={() => setMenu(false)}
          >
            {(
              [
                ['New project', 'Ctrl+N', newProjectAction],
                ['Open project…', 'Ctrl+O', () => openProject()],
                ['Save', 'Ctrl+S', () => saveProject()],
                ['Save as…', 'Ctrl+Shift+S', () => saveProject(true)],
                ['Import media…', 'Ctrl+I', async () => useStore.getState().importPaths(await window.api.importDialog())],
                ['Export video…', 'Ctrl+E', () => setExportOpen(true)],
                ['Keyboard shortcuts', '', () => setHelp(true)]
              ] as [string, string, () => unknown][]
            ).map(([label, key, fn]) => (
              <button
                key={label}
                className="ghost"
                style={{ justifyContent: 'space-between' }}
                onClick={() => {
                  setMenu(false)
                  void fn()
                }}
              >
                <span>{label}</span>
                <span className="hint">{key}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <span className="projname" title={name}>
        {name}
        {dirty ? ' •' : ''}
      </span>
      <button className="icon ghost" title="Undo (Ctrl+Z)" disabled={!canUndo} onClick={undo}>
        ↶
      </button>
      <button className="icon ghost" title="Redo (Ctrl+Y)" disabled={!canRedo} onClick={redo}>
        ↷
      </button>
      <div className="tabs">
        {TABS.map((t, i) => (
          <button
            key={t.id}
            className={`${workspace === t.id ? 'active' : ''} ${t.id === 'record' ? 'rec-tab' : ''}`}
            onClick={() => setWorkspace(t.id)}
          >
            {t.id === 'record' && <span className="rdot" />}
            {t.label}
            <span className="k">{i + 1}</span>
          </button>
        ))}
      </div>
      <div className="seg" title="Video shape: regular YouTube (wide) or Shorts (tall)">
        <button className={format === 'landscape' ? 'active' : ''} onClick={() => setFormat('landscape')}>
          ▭ YouTube 16:9
        </button>
        <button className={format === 'portrait' ? 'active' : ''} onClick={() => setFormat('portrait')}>
          ▯ Shorts 9:16
        </button>
      </div>
      <button className="icon ghost" title="Keyboard shortcuts" onClick={() => setHelp(true)}>
        ?
      </button>
      <button className="primary" disabled={!hasClips} onClick={() => setExportOpen(true)}>
        ⇪ Export
      </button>
      {help && (
        <div className="modal-bg" onClick={() => setHelp(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>Keyboard shortcuts</h2>
            <div className="body shortcuts">
              {SHORTCUTS.map(([k, d]) => (
                <div key={k} style={{ display: 'contents' }}>
                  <span className="kbd">{k}</span>
                  <span>{d}</span>
                </div>
              ))}
            </div>
            <div className="foot">
              <button className="primary" onClick={() => setHelp(false)}>
                Got it
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
