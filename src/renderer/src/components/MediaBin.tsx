import { useEffect, useState } from 'react'
import { useStore, useTime } from '../store'
import { mediaUrl } from '../engine/preview'
import type { MediaItem, TrackRole } from '@shared/types'
import { fmtDur } from '../util'

export function MediaBin(): React.JSX.Element {
  const media = useStore((s) => s.project.media)
  const importing = useStore((s) => s.importing)
  const workspace = useStore((s) => s.workspace)
  const importPaths = useStore((s) => s.importPaths)
  const [progress, setProgress] = useState<Record<string, number>>({})
  const [filter, setFilter] = useState<'all' | 'video' | 'audio' | 'image'>('all')

  useEffect(() => {
    window.api.onMediaProgress((d) => setProgress((p) => ({ ...p, [d.path]: d.pct })))
  }, [])

  useEffect(() => setFilter(workspace === 'audio' ? 'audio' : 'all'), [workspace])

  const doImport = async (): Promise<void> => {
    const paths = await window.api.importDialog()
    if (paths.length) await importPaths(paths)
  }
  const shown = media.filter((m) => filter === 'all' || m.type === filter)

  return (
    <>
      <div className="panel-head">
        Media
        <span className="spacer" />
        <button onClick={doImport}>＋ Import</button>
      </div>
      <div className="panel-body">
        {media.length === 0 && (
          <div className="dropzone" onClick={doImport}>
            <div style={{ fontSize: 28 }}>⬇</div>
            <b>Drop videos, music or pictures here</b>
            <div className="hint">or click to browse</div>
          </div>
        )}
        {Object.keys(importing).map((p) => (
          <div key={p} className="importing">
            Importing {p.split(/[\\/]/).pop()}
            {progress[p] !== undefined && ' (making a smooth playback copy)'}
            <div className="progressbar">
              <div style={{ width: `${Math.round((progress[p] ?? 0.05) * 100)}%` }} />
            </div>
          </div>
        ))}
        {media.length > 0 && (
          <div className="seg" style={{ marginBottom: 10 }}>
            {(['all', 'video', 'audio', 'image'] as const).map((f) => (
              <button key={f} className={filter === f ? 'active' : ''} style={{ flex: 1 }} onClick={() => setFilter(f)}>
                {f === 'all' ? 'All' : f === 'video' ? 'Video' : f === 'audio' ? 'Audio' : 'Pictures'}
              </button>
            ))}
          </div>
        )}
        <div className="media-grid">
          {shown.map((m) => (
            <MediaCard key={m.id} m={m} />
          ))}
        </div>
        {media.length > 0 && (
          <p className="hint" style={{ marginTop: 12 }}>
            Drag a file onto the timeline, or hover and click <b>Add</b> to put it at the end. Sound from videos goes onto its own
            track in the Audio workspace automatically.
          </p>
        )}
      </div>
    </>
  )
}

function MediaCard({ m }: { m: MediaItem }): React.JSX.Element {
  const addMedia = useStore((s) => s.addMedia)
  const removeMedia = useStore((s) => s.removeMedia)
  const project = useStore((s) => s.project)
  const [menu, setMenu] = useState(false)
  const thumbStyle: React.CSSProperties = {}
  if (m.type === 'image') thumbStyle.backgroundImage = `url("${mediaUrl(m.path)}")`
  else if (m.thumbStrip) {
    thumbStyle.backgroundImage = `url("${mediaUrl(m.thumbStrip)}")`
    thumbStyle.backgroundSize = `${(m.thumbCount || 1) * 100}% 100%`
    thumbStyle.backgroundPosition = '0 0'
  }
  const addTo = (role?: TrackRole): void => {
    const track = role ? project.tracks.find((t) => t.role === role) : undefined
    addMedia(m.id, { trackId: track?.id, mode: role ? 'playhead' : 'append', time: useTime.getState().t })
    setMenu(false)
  }
  return (
    <div
      className="media-item"
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-media', m.id)
        e.dataTransfer.effectAllowed = 'copy'
      }}
      onDoubleClick={() => addTo()}
      onContextMenu={(e) => {
        e.preventDefault()
        if (window.confirm(`Remove "${m.name}" from this project?`)) removeMedia(m.id)
      }}
      title={`${m.name}\nDouble-click to add at the end. Right-click to remove.`}
    >
      <div className="thumb" style={thumbStyle}>
        {m.type === 'audio' && '♪'}
      </div>
      <span className="badge">{m.type === 'video' ? (m.hasAudio ? '🎬 + ♪' : '🎬') : m.type === 'audio' ? '♪' : '🖼'}</span>
      {m.type === 'audio' ? (
        <button className="add" onClick={() => setMenu(!menu)}>
          ＋ Add ▾
        </button>
      ) : (
        <button className="add" onClick={() => addTo()}>
          ＋ Add
        </button>
      )}
      {menu && (
        <div style={{ position: 'absolute', top: 26, right: 4, zIndex: 10, background: 'var(--panel)', border: '1px solid var(--line)', borderRadius: 6, display: 'flex', flexDirection: 'column' }} onMouseLeave={() => setMenu(false)}>
          <button className="ghost" onClick={() => addTo('voice')}>as Voice</button>
          <button className="ghost" onClick={() => addTo('music')}>as Music</button>
          <button className="ghost" onClick={() => addTo('sfx')}>as Sound effect</button>
        </div>
      )}
      <div className="meta">
        <span>{m.name}</span>
        <span className="hint">{m.type === 'image' ? 'Picture' : fmtDur(m.duration)}</span>
      </div>
    </div>
  )
}
