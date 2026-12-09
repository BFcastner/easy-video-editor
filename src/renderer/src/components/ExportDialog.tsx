import { useRef, useState } from 'react'
import { useStore, projectDuration } from '../store'
import { engine } from '../engine/preview'
import { renderTextPng } from '../engine/text'
import { frameSize, type ExportSettings, type Format } from '@shared/types'
import { fmtDur } from '../util'

const RES: { h: number; label: string; note: string }[] = [
  { h: 720, label: '720p', note: 'HD · small file' },
  { h: 1080, label: '1080p', note: 'Full HD · recommended' },
  { h: 1440, label: '1440p', note: '2K · sharper on YouTube' },
  { h: 2160, label: '4K', note: 'Largest · slowest' }
]

type Phase = 'settings' | 'running' | 'done' | 'error'

export function ExportDialog(): React.JSX.Element {
  const project = useStore((s) => s.project)
  const setOpen = useStore((s) => s.setExportOpen)
  const [format, setFormat] = useState<Format>(project.format)
  const [height, setHeight] = useState(1080)
  const [fps, setFps] = useState<30 | 60>(30)
  const [quality, setQuality] = useState<ExportSettings['quality']>('good')
  const [loud, setLoud] = useState(true)
  const [phase, setPhase] = useState<Phase>('settings')
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState('')
  const [outPath, setOutPath] = useState('')
  const startedAt = useRef(0)
  const dur = projectDuration(project)
  const { w, h } = frameSize(format, height)

  // Rough size estimate (H.264 at these quality levels).
  const mbps = (height / 1080) ** 1.6 * (fps === 60 ? 1.4 : 1) * (quality === 'best' ? 14 : quality === 'good' ? 9 : 5)
  const sizeMB = (dur * (mbps + 0.25)) / 8

  const start = async (): Promise<void> => {
    const base = (project.name === 'Untitled project' ? 'My video' : project.name) + (format === 'portrait' ? ' (Short)' : '')
    const path = await window.api.chooseExportFile(`${base}.mp4`)
    if (!path) return
    engine.pause()
    setOutPath(path)
    setPhase('running')
    setProgress(0)
    startedAt.current = performance.now()
    try {
      const textImages: Record<string, string> = {}
      for (const c of project.clips) {
        if (c.type === 'text' && c.text) {
          const png = await renderTextPng(c.text, w, h)
          textImages[c.id] = await window.api.writeImage(`${c.id}-${w}x${h}`, png)
        }
      }
      window.api.onExportProgress((p) => setProgress(p))
      const settings: ExportSettings = { outputPath: path, format, height, fps, quality, normalizeLoudness: loud }
      const r = await window.api.startExport({ project, settings, textImages })
      if (r.ok) setPhase('done')
      else if (r.canceled) setPhase('settings')
      else {
        setError(r.error || 'Unknown error')
        setPhase('error')
      }
    } catch (e) {
      setError((e as Error).message)
      setPhase('error')
    }
  }

  const elapsed = (performance.now() - startedAt.current) / 1000
  const eta = progress > 0.02 ? (elapsed / progress) * (1 - progress) : null

  return (
    <div className="modal-bg">
      <div className="modal">
        <h2>Export video</h2>
        {phase === 'settings' && (
          <>
            <div className="body">
              <div className="choice-grid">
                <button className={`choice ${format === 'landscape' ? 'active' : ''}`} onClick={() => setFormat('landscape')}>
                  <span className="shape" style={{ width: 40, height: 23 }} />
                  <span>
                    <b>YouTube video</b>
                    <small>16:9 wide</small>
                  </span>
                </button>
                <button
                  className={`choice ${format === 'portrait' ? 'active' : ''}`}
                  onClick={() => {
                    setFormat('portrait')
                    if (height > 1080) setHeight(1080)
                  }}
                >
                  <span className="shape" style={{ width: 18, height: 32 }} />
                  <span>
                    <b>YouTube Shorts</b>
                    <small>9:16 tall</small>
                  </span>
                </button>
              </div>
              {format !== project.format && (
                <div className="warn">
                  Your project is set up as {project.format === 'landscape' ? 'a wide video' : 'a Short'}. Things will be re-arranged to fit. Switch the
                  shape at the top of the window first to preview how it will look.
                </div>
              )}
              {format === 'portrait' && dur > 180 && <div className="warn">Shorts can be at most 3 minutes long. This video is {fmtDur(dur)}.</div>}
              <div className="field-label">Quality (resolution)</div>
              <div className="res-row">
                {RES.map((r) => (
                  <button key={r.h} className={height === r.h ? 'on' : ''} onClick={() => setHeight(r.h)}>
                    {r.label}
                    <small>{r.note}</small>
                  </button>
                ))}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
                <div>
                  <div className="field-label">Frame rate</div>
                  <div className="seg">
                    {([30, 60] as const).map((f) => (
                      <button key={f} className={fps === f ? 'active' : ''} style={{ flex: 1 }} onClick={() => setFps(f)}>
                        {f} fps
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="field-label">File size</div>
                  <div className="seg">
                    {(
                      [
                        ['best', 'Best'],
                        ['good', 'Balanced'],
                        ['small', 'Smaller']
                      ] as const
                    ).map(([q, l]) => (
                      <button key={q} className={quality === q ? 'active' : ''} style={{ flex: 1 }} onClick={() => setQuality(q)}>
                        {l}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <label className="field-row" style={{ marginTop: 14, cursor: 'pointer' }}>
                <input type="checkbox" checked={loud} onChange={(e) => setLoud(e.target.checked)} />
                <span>Make volume YouTube-ready (evens out loudness to the level YouTube expects)</span>
              </label>
              <p className="hint" style={{ marginTop: 14 }}>
                {w}×{h} · {fps} fps · MP4 (H.264 + AAC) · {fmtDur(dur)} long · about {sizeMB < 1000 ? `${Math.max(1, Math.round(sizeMB))} MB` : `${(sizeMB / 1000).toFixed(1)} GB`}
              </p>
            </div>
            <div className="foot">
              <button onClick={() => setOpen(false)}>Cancel</button>
              <button className="primary" disabled={dur <= 0} onClick={() => void start()}>
                Export…
              </button>
            </div>
          </>
        )}
        {phase === 'running' && (
          <>
            <div className="body">
              <p>Exporting to {outPath.split(/[\\/]/).pop()}…</p>
              <div className="progressbar" style={{ height: 10 }}>
                <div style={{ width: `${Math.round(progress * 100)}%` }} />
              </div>
              <p className="hint">
                {Math.round(progress * 100)}% {eta !== null && `· about ${fmtDur(eta)} left`}
              </p>
              <p className="hint">You can keep this window open. Exporting uses a lot of your computer's power.</p>
            </div>
            <div className="foot">
              <button onClick={() => void window.api.cancelExport()}>Cancel export</button>
            </div>
          </>
        )}
        {phase === 'done' && (
          <>
            <div className="body">
              <p style={{ fontSize: 15 }}>✅ Your video is ready!</p>
              <p className="hint">{outPath}</p>
            </div>
            <div className="foot">
              <button onClick={() => void window.api.showItem(outPath)}>Show in folder</button>
              <button className="primary" onClick={() => setOpen(false)}>
                Done
              </button>
            </div>
          </>
        )}
        {phase === 'error' && (
          <>
            <div className="body">
              <p>Something went wrong while exporting.</p>
              <pre style={{ whiteSpace: 'pre-wrap', fontSize: 11, maxHeight: 220, overflow: 'auto', background: '#121317', padding: 8, borderRadius: 6, userSelect: 'text' }}>{error}</pre>
            </div>
            <div className="foot">
              <button onClick={() => setPhase('settings')}>Back</button>
              <button className="primary" onClick={() => setOpen(false)}>
                Close
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
