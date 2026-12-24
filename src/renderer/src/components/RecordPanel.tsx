import { useEffect, useState } from 'react'
import { engine } from '../engine/preview'
import { chooseArea, probe, recorderVisible, runBenchmark, startRecording, stopRecording, togglePause, useRec, type BenchResult, type RecQuality } from '../recorder'

function fmtClock(s: number): string {
  const t = Math.max(0, Math.floor(s))
  const z = (n: number): string => String(n).padStart(2, '0')
  return `${z(Math.floor(t / 3600))}:${z(Math.floor((t % 3600) / 60))}:${z(t % 60)}`
}

function fmtBytes(b: number): string {
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(1)} GB`
  return `${Math.max(1, Math.round(b / 1024 ** 2))} MB`
}

function fmtLong(min: number): string {
  if (min < 60) return `${Math.round(min)} minutes`
  const h = min / 60
  return h >= 10 ? `${Math.round(h)} hours` : `${Math.round(h * 10) / 10} hours`
}

function BenchSummary({ b }: { b: BenchResult }): React.JSX.Element {
  if (!b.ok) return <div className="rec-warn soft">The test didn't finish: {b.error}</div>
  const verdict =
    b.verdict === 'smooth'
      ? { cls: 'good', txt: '✓ Smooth. Your PC can record this without dropping frames.' }
      : b.verdict === 'mostly'
        ? { cls: 'ok', txt: 'Mostly smooth. A few frames were dropped. 30 fps or "Good" quality will be fully smooth.' }
        : { cls: 'bad', txt: 'Your PC is struggling at these settings. Choose 30 fps or "Good" quality, then test again.' }
  const capped = b.refresh && b.target && b.refresh < b.target
  return (
    <div className={`rec-bench ${verdict.cls}`}>
      <div className="v">{verdict.txt}</div>
      <div className="hint">
        Recorded {b.fps} of {Math.min(b.target || 60, b.refresh || 60)} frames per second at {b.width} × {b.height} with {b.encoderLabel}.
        {capped ? ` Your screen refreshes ${b.refresh} times a second, so recordings can't be smoother than that.` : ''}
        {b.mbPerMin !== undefined ? ` About ${fmtBytes(b.mbPerMin * 1024 ** 2)} per minute of recording.` : ''}
        {b.minutesLeft !== null && b.minutesLeft !== undefined ? ` Your free space (${b.freeGB} GB) is enough for about ${fmtLong(b.minutesLeft)} of recording.` : ''}
      </div>
    </div>
  )
}

function Meter({ level, off }: { level: number; off?: boolean }): React.JSX.Element {
  const db = level > 0 ? 20 * Math.log10(level) : -60
  const pct = off ? 0 : Math.max(0, Math.min(100, ((db + 60) / 60) * 100))
  return (
    <div className="rec-meter" title={off ? 'Off' : `${Math.round(db)} dB`}>
      <div style={{ width: `${pct}%` }} className={db > -3 ? 'hot' : ''} />
    </div>
  )
}

export function RecordPanel(): React.JSX.Element {
  const p = useRec((s) => s.probe)
  const probing = useRec((s) => s.probing)
  const s = useRec((st) => st.settings)
  const set = useRec((st) => st.set)
  const phase = useRec((st) => st.phase)
  const elapsed = useRec((st) => st.elapsed)
  const since = useRec((st) => st.since)
  const micLevel = useRec((st) => st.micLevel)
  const deskLevel = useRec((st) => st.deskLevel)
  const micDevices = useRec((st) => st.micDevices)
  const micError = useRec((st) => st.micError)
  const deskError = useRec((st) => st.deskError)
  const error = useRec((st) => st.error)
  const last = useRec((st) => st.last)
  const hint = useRec((st) => st.hint)
  const stats = useRec((st) => st.stats)
  const bench = useRec((st) => st.bench)
  const benchRunning = useRec((st) => st.benchRunning)
  const game = useRec((st) => st.game)
  const [, tick] = useState(0)

  useEffect(() => {
    engine.pause()
    recorderVisible(true)
    return () => recorderVisible(false)
  }, [])
  useEffect(() => {
    if (phase !== 'recording') return
    const t = setInterval(() => tick((n) => n + 1), 250)
    return () => clearInterval(t)
  }, [phase])

  const time = elapsed + (phase === 'recording' && since ? (Date.now() - since) / 1000 : 0)
  const active = phase !== 'idle'
  const displays = p?.displays || []
  const areaDisplay = displays.find((d) => d.id === s.areaDisplayId)
  const keys = p?.hotkeys
  const canStart = !!p?.ok && phase === 'idle' && !benchRunning
  const benchKey = `${s.displayId}:${s.fps}:${s.quality}`
  const benchMatches = bench?.settingsKey === benchKey

  return (
    <div className="rec-panel">
      <div className="rec-scroll">
        <div className="rec-head">
          <div>
            <h1>Screen recorder</h1>
            <div className="hint">Record your screen, your voice and your game or desktop sound. No time limits, no watermark.</div>
          </div>
          <button className="ghost" onClick={() => void window.api.rec.openFolder()}>
            📁 Open recordings folder
          </button>
        </div>

        {p && !p.ok && <div className="rec-warn">{p.error}</div>}
        {error && <div className="rec-warn">{error}</div>}
        {hint && phase === 'idle' && <div className="rec-note">🎮 {hint}</div>}
        {p?.ok && !p.overlayHidden && (
          <div className="rec-warn soft">
            This version of Windows can't hide the REC sign and outline from recordings. Update to Windows 10 (version 2004) or newer to keep them out of your videos.
          </div>
        )}

        <section>
          <h3>What to record</h3>
          <div className="rec-targets">
            {displays.map((d) => (
              <button
                key={d.id}
                disabled={active}
                className={`rec-target ${s.target === 'screen' && s.displayId === d.id ? 'on' : ''}`}
                onClick={() => set({ target: 'screen', displayId: d.id })}
              >
                <span className="ico">🖥</span>
                <b>{d.label}</b>
                <span className="hint">
                  {d.physW} × {d.physH}
                </span>
              </button>
            ))}
            <button
              disabled={active}
              className={`rec-target ${s.target === 'area' && s.area ? 'on' : ''}`}
              onClick={() => (s.area && s.target !== 'area' ? set({ target: 'area' }) : void chooseArea())}
            >
              <span className="ico">⬚</span>
              <b>Part of the screen</b>
              <span className="hint">
                {s.area && areaDisplay
                  ? `${Math.round(s.area.w * areaDisplay.scaleFactor / 2) * 2} × ${Math.round(s.area.h * areaDisplay.scaleFactor / 2) * 2}`
                  : 'Drag to choose an area'}
              </span>
            </button>
            <button
              disabled={active || !p?.gameMode}
              className={`rec-target ${s.target === 'game' ? 'on' : ''}`}
              title={p && !p.gameMode ? 'Game mode needs Windows 10 (version 2004) or newer' : ''}
              onClick={() => set({ target: 'game' })}
            >
              <span className="ico">🎮</span>
              <b>Game mode</b>
              <span className="hint">{p && !p.gameMode ? 'Not available on this PC' : 'Records just the game, even fullscreen'}</span>
            </button>
          </div>
          {s.target === 'area' && s.area && (
            <button className="link" disabled={active} onClick={() => void chooseArea()}>
              Choose a different area…
            </button>
          )}
          {s.target === 'game' && (
            <div className="rec-game">
              <b>How to record a game:</b> start your game, then press <span className="kbd">{keys?.toggle || 'F12'}</span> while you're in it.
              Press it again to stop. Only the game window is recorded, so pop-ups, notifications and other windows stay out of the video,
              and it keeps working in fullscreen. It watches the screen the same way Windows' own Game Bar does, so it doesn't touch the game
              itself.
              {game && phase !== 'idle' && (
                <div className="hint" style={{ marginTop: 4 }}>
                  Recording: {game.title || game.exe} ({game.w} × {game.h})
                </div>
              )}
              <label className="rec-check" style={{ marginTop: 6 }}>
                <input type="checkbox" checked={s.gameIndicator} disabled={active} onChange={(e) => set({ gameIndicator: e.target.checked })} />
                Show a small REC timer in the corner while gaming (never in the video)
              </label>
            </div>
          )}
        </section>

        <section className="rec-grid">
          <div>
            <h3>Smoothness</h3>
            <div className="seg">
              {([30, 60] as const).map((f) => (
                <button key={f} disabled={active} className={s.fps === f ? 'active' : ''} onClick={() => set({ fps: f })}>
                  {f} fps{f === 60 ? ' (games)' : ''}
                </button>
              ))}
            </div>
          </div>
          <div>
            <h3>Quality</h3>
            <div className="seg">
              {(
                [
                  ['high', 'Best'],
                  ['medium', 'Good'],
                  ['small', 'Smaller file']
                ] as [RecQuality, string][]
              ).map(([q, label]) => (
                <button key={q} disabled={active} className={s.quality === q ? 'active' : ''} onClick={() => set({ quality: q })}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="rec-enc">
            <h3>Encoding with</h3>
            {probing ? (
              <span className="hint">Checking your graphics card…</span>
            ) : p?.ok ? (
              <span>
                {p.gpu ? '⚡ ' : ''}
                {p.encoderLabel}
                {p.gpu && <span className="hint"> · low impact on games</span>}
                <span className="hint">
                  {' '}
                  · saved for this PC{' '}
                  <button className="link" disabled={active || probing} onClick={() => void probe(true)} title="Check the graphics card and capture method again">
                    Re-check
                  </button>
                </span>
              </span>
            ) : (
              <span className="hint">—</span>
            )}
          </div>
        </section>
        {p?.driverTip && <div className="rec-warn soft">{p.driverTip}</div>}

        <section className="rec-test">
          <div className="row">
            <div>
              <h3>Test my PC</h3>
              <div className="hint">
                A 6-second test recording of a fast-moving picture with the settings above. It shows whether recording will be smooth,
                how big the files get and how long you can record before your disk is full.
              </div>
            </div>
            <button disabled={active || benchRunning || !p?.ok} onClick={() => void runBenchmark()}>
              {benchRunning ? 'Testing…' : bench?.ok ? 'Test again' : 'Test my PC'}
            </button>
          </div>
          {bench && !benchRunning && (
            <>
              <BenchSummary b={bench} />
              {!benchMatches && bench.ok && <div className="hint">This result was for other settings. Test again to check these ones.</div>}
            </>
          )}
          {p?.ok && !p.smoothCapture && p.platform === 'win32' && (
            <div className="hint" style={{ marginTop: 6 }}>
              This PC uses the older capture method, so 60 fps can look slightly uneven. Updating Windows and your graphics driver unlocks the
              smoother one.
            </div>
          )}
        </section>

        <section>
          <h3>Sound</h3>
          <div className="rec-audio">
            <label className="rec-check">
              <input type="checkbox" checked={s.micOn} disabled={active} onChange={(e) => set({ micOn: e.target.checked })} />
              🎙 Microphone
            </label>
            <select disabled={!s.micOn || active} value={s.micDevice} onChange={(e) => set({ micDevice: e.target.value })}>
              <option value="">Default microphone</option>
              {micDevices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))}
            </select>
            <Meter level={micLevel} off={!s.micOn} />
            <input
              type="range" min={0} max={2} step={0.05} value={s.micGain} disabled={!s.micOn}
              title={`Volume ${Math.round(s.micGain * 100)}%`}
              onChange={(e) => set({ micGain: Number(e.target.value) })}
            />
            <span className="hint vol">{Math.round(s.micGain * 100)}%</span>

            <label className="rec-check">
              <input type="checkbox" checked={s.deskOn} disabled={active} onChange={(e) => set({ deskOn: e.target.checked })} />
              🔊 Desktop & game sound
            </label>
            <span className="hint">Everything you hear from your PC</span>
            <Meter level={deskLevel} off={!s.deskOn} />
            <input
              type="range" min={0} max={2} step={0.05} value={s.deskGain} disabled={!s.deskOn}
              title={`Volume ${Math.round(s.deskGain * 100)}%`}
              onChange={(e) => set({ deskGain: Number(e.target.value) })}
            />
            <span className="hint vol">{Math.round(s.deskGain * 100)}%</span>
          </div>
          {micError && s.micOn && <div className="rec-warn soft">{micError}</div>}
          {deskError && s.deskOn && <div className="rec-warn soft">{deskError}</div>}
          <div className="hint" style={{ marginTop: 6 }}>
            Your voice and the desktop sound are saved as separate tracks, so you can change their volumes later on the timeline.
          </div>
        </section>

        <section className="rec-opts">
          <label className="rec-check">
            <input type="checkbox" checked={s.drawMouse} disabled={active} onChange={(e) => set({ drawMouse: e.target.checked })} />
            Show the mouse pointer
          </label>
          <label className="rec-check">
            <input type="checkbox" checked={s.hideEditor} disabled={active} onChange={(e) => set({ hideEditor: e.target.checked })} />
            Hide the editor while recording
          </label>
          <label className="rec-check">
            <input type="checkbox" checked={s.addToTimeline} onChange={(e) => set({ addToTimeline: e.target.checked })} />
            Put the recording on the timeline when I stop
          </label>
        </section>
      </div>

      <div className="rec-bar">
        {phase === 'idle' || phase === 'starting' ? (
          <>
            <button className="rec-go" disabled={!canStart} onClick={() => void startRecording()}>
              <span className="rdot" /> {phase === 'starting' ? 'Starting…' : 'Start recording'}
              {keys?.toggle && <span className="k">{keys.toggle}</span>}
            </button>
            <div className="hint">
              The REC sign, timer and the green outline are only on your screen. They won't appear in the video.
              {keys?.toggle && (
                <>
                  {' '}
                  Press <span className="kbd">{keys.toggle}</span> anywhere to start or stop
                  {keys.pause && (
                    <>
                      , <span className="kbd">{keys.pause}</span> to pause
                    </>
                  )}
                  {keys.draw && s.target !== 'game' && (
                    <>
                      , <span className="kbd">{keys.draw}</span> to draw on the screen
                    </>
                  )}
                  .
                </>
              )}
            </div>
            {!p && !probing && (
              <button onClick={() => void probe(true)} className="ghost">
                Retry
              </button>
            )}
          </>
        ) : (
          <>
            <span className={`rec-live ${phase}`}>
              <span className="rdot" /> {phase === 'paused' ? 'Paused' : phase === 'saving' ? 'Saving…' : 'Recording'}
            </span>
            <span className="rec-time">{fmtClock(time)}</span>
            {stats && (
              <span className={`rec-health ${stats.disk !== 'ok' ? 'bad' : stats.busy ? 'warn' : 'good'}`}>
                {stats.disk !== 'ok'
                  ? `Disk almost full (${stats.freeBytes ? Math.round(stats.freeBytes / 1024 ** 3) : 0} GB left)`
                  : stats.busy
                    ? 'PC is struggling: try 30 fps next time'
                    : `Smooth · ${fmtBytes(stats.recordedBytes)}`}
              </span>
            )}
            <button disabled={phase === 'saving'} onClick={() => void togglePause()}>
              {phase === 'paused' ? '▶ Resume' : '❚❚ Pause'}
              {keys?.pause && <span className="k">{keys.pause}</span>}
            </button>
            <button className="danger" disabled={phase === 'saving'} onClick={() => void stopRecording()}>
              ■ Stop
              {keys?.toggle && <span className="k">{keys.toggle}</span>}
            </button>
          </>
        )}
        {last && phase === 'idle' && (
          <button className="ghost" style={{ marginLeft: 'auto' }} onClick={() => void window.api.showItem(last.video)}>
            Show last recording
          </button>
        )}
      </div>
    </div>
  )
}
