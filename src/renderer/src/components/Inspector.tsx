import { useEffect, useRef, useState } from 'react'
import { useStore, useTime } from '../store'
import { engine } from '../engine/preview'
import { applyAudioCleanup, setReverse, setSpeed } from '../projectIO'
import { FONTS } from '../engine/text'
import { clipDuration, clipSpeed, defaultEffects, defaultVisual, type Clip, type Fit, type TrackRole } from '@shared/types'
import { Seg, Slider, Toggle, pct, secs, useLiveEdit } from './controls'
import { fmtDur } from '../util'

export function Inspector(): React.JSX.Element {
  const workspace = useStore((s) => s.workspace)
  const project = useStore((s) => s.project)
  const selection = useStore((s) => s.selection)
  const sel = project.clips.filter((c) => selection.includes(c.id))

  if (workspace === 'audio') {
    const audio = sel.filter((c) => c.type === 'audio')
    return (
      <>
        <div className="panel-head">Sound</div>
        <div className="panel-body">
          {audio.length ? <AudioInspector clips={audio} /> : <p className="hint">Select a sound clip on the timeline to change its volume, fades and clean-up.</p>}
          <Mixer />
        </div>
      </>
    )
  }
  const visual = sel.filter((c) => c.type !== 'audio')
  if (workspace === 'effects') {
    return (
      <>
        <div className="panel-head">Effect settings</div>
        <div className="panel-body">
          {visual.length ? <EffectsInspector clips={visual} /> : <p className="hint">Select a clip on the timeline, then pick an effect on the left or adjust its settings here.</p>}
        </div>
      </>
    )
  }
  return (
    <>
      <div className="panel-head">{visual.length === 1 ? kindLabel(visual[0]) : visual.length > 1 ? `${visual.length} clips` : 'Inspector'}</div>
      <div className="panel-body">
        {visual.length === 0 && <ProjectInfo />}
        {visual.length === 1 && visual[0].type === 'text' && <TextInspector c={visual[0]} />}
        {visual.length === 1 && visual[0].type === 'blur' && <BlurInspector c={visual[0]} />}
        {visual.length >= 1 && visual.every((c) => c.type === 'video' || c.type === 'image') && <VisualInspector clips={visual} />}
        {visual.length >= 1 && <TimingInfo clips={visual} />}
      </div>
    </>
  )
}

function kindLabel(c: Clip): string {
  return c.type === 'video' ? 'Video clip' : c.type === 'image' ? 'Picture' : c.type === 'text' ? 'Text' : c.type === 'blur' ? 'Blur box' : 'Clip'
}

function ProjectInfo(): React.JSX.Element {
  const p = useStore((s) => s.project)
  return (
    <div className="hint">
      <p>
        <b style={{ color: 'var(--text)' }}>Quick start</b>
      </p>
      <ol style={{ paddingLeft: 18, lineHeight: 1.7 }}>
        <li>Import clips with the Import button or by dragging files in.</li>
        <li>Drag clips onto the Main video track. Drop between two clips to insert.</li>
        <li>
          Move the playhead and press <span className="kbd">S</span> to split. Select a piece and press <span className="kbd">Delete</span>.
        </li>
        <li>Use the Audio tab for voice, music and clean-up, and Effects for zooms and transitions.</li>
        <li>Click Export when you're done.</li>
      </ol>
      <p>
        {p.media.length} files · {p.clips.length} clips · {p.format === 'landscape' ? 'YouTube 16:9' : 'Shorts 9:16'}
      </p>
    </div>
  )
}

function TimingInfo({ clips }: { clips: Clip[] }): React.JSX.Element {
  const c = clips[0]
  const ed = useLiveEdit(clips.map((x) => x.id))
  const untimed = clips.every((x) => x.type === 'image' || x.type === 'text' || x.type === 'blur')
  return (
    <div className="section">
      <h4>Timing</h4>
      {clips.length === 1 && (
        <p className="hint">
          Starts at {fmtDur(c.start)} · lasts {clipDuration(c).toFixed(1)}s
        </p>
      )}
      {untimed && (
        <div className="field">
          <label>Length (seconds)</label>
          <input
            type="number"
            min={0.2}
            step={0.5}
            value={Number(clipDuration(c).toFixed(2))}
            onChange={(e) => {
              const v = Math.max(0.2, Number(e.target.value) || 0.2)
              ed.once((x) => (x.out = x.in + v))
            }}
            style={{ width: 90 }}
          />
        </div>
      )}
    </div>
  )
}

function VisualInspector({ clips }: { clips: Clip[] }): React.JSX.Element {
  const ids = clips.map((c) => c.id)
  const c = clips[0]
  const v = c.visual!
  const ed = useLiveEdit(ids)
  return (
    <>
      <div className="section" style={{ borderTop: 'none', marginTop: 0, paddingTop: 0 }}>
        <h4>Fit in frame</h4>
        <Seg<Fit>
          value={v.fit}
          options={[
            ['fit', 'Fit'],
            ['fill', 'Fill'],
            ['blur', 'Blur fill']
          ]}
          onChange={(f) => ed.once((x) => (x.visual!.fit = f))}
        />
        <p className="hint" style={{ marginTop: -4 }}>
          Fit shows the whole picture. Fill crops to fill the screen. Blur fill puts a blurred copy behind it (great for Shorts).
        </p>
      </div>
      <div className="section">
        <h4>Position & size</h4>
        <Slider label="Size" value={v.scale} min={0.05} max={3} step={0.01} display={pct} ids={ids} apply={(x, val) => (x.visual!.scale = val)} />
        <Slider label="Left / right" value={v.x} min={-0.5} max={1.5} step={0.005} display={(n) => `${Math.round((n - 0.5) * 100)}`} ids={ids} apply={(x, val) => (x.visual!.x = val)} />
        <Slider label="Up / down" value={v.y} min={-0.5} max={1.5} step={0.005} display={(n) => `${Math.round((n - 0.5) * 100)}`} ids={ids} apply={(x, val) => (x.visual!.y = val)} />
        <Slider label="Opacity" value={v.opacity} min={0} max={1} step={0.01} display={pct} ids={ids} apply={(x, val) => (x.visual!.opacity = val)} />
        <div className="chips">
          <button onClick={() => ed.once((x) => (x.visual = { ...defaultVisual(), fit: x.visual!.fit }))}>Full screen</button>
          <button onClick={() => ed.once((x) => Object.assign(x.visual!, { scale: 0.35, x: 0.79, y: 0.23 }))}>Top-right corner</button>
          <button onClick={() => ed.once((x) => Object.assign(x.visual!, { scale: 0.35, x: 0.21, y: 0.77 }))}>Bottom-left</button>
        </div>
        <p className="hint">Tip: you can also drag the box in the preview to move it, and drag its corner to resize.</p>
      </div>
      <SpeedControls clips={linkedToo(clips)} />
    </>
  )
}

/** The selected clips plus any sound/video linked to them (so speed changes keep them in sync). */
function linkedToo(clips: Clip[]): Clip[] {
  const p = useStore.getState().project
  const links = new Set(clips.map((c) => c.linkId).filter(Boolean))
  return p.clips.filter((c) => clips.some((x) => x.id === c.id) || (c.linkId && links.has(c.linkId)))
}

function TextInspector({ c }: { c: Clip }): React.JSX.Element {
  const t = c.text!
  const ids = [c.id]
  const ed = useLiveEdit(ids)
  const [draft, setDraft] = useState(t.text)
  useEffect(() => setDraft(t.text), [c.id, t.text])
  const set = (patch: Partial<typeof t>): void => ed.once((x) => Object.assign(x.text!, patch))
  return (
    <>
      <div className="field">
        <label>Text</label>
        <textarea
          rows={3}
          value={draft}
          autoFocus
          onChange={(e) => {
            setDraft(e.target.value)
            const val = e.target.value
            ed.live((x) => (x.text!.text = val))
          }}
          onBlur={() => ed.end()}
        />
      </div>
      <div className="field-row" style={{ marginBottom: 12 }}>
        <select value={t.font} onChange={(e) => set({ font: e.target.value })} style={{ flex: 1 }}>
          {FONTS.map((f) => (
            <option key={f} value={f} style={{ fontFamily: f }}>
              {f}
            </option>
          ))}
        </select>
        <button className={t.bold ? 'on icon' : 'icon'} onClick={() => set({ bold: !t.bold })}>
          <b>B</b>
        </button>
        <button className={t.italic ? 'on icon' : 'icon'} onClick={() => set({ italic: !t.italic })}>
          <i>I</i>
        </button>
      </div>
      <Seg<'left' | 'center' | 'right'>
        value={t.align}
        options={[
          ['left', 'Left'],
          ['center', 'Center'],
          ['right', 'Right']
        ]}
        onChange={(a) => set({ align: a })}
      />
      <Slider label="Size" value={t.size} min={0.02} max={0.3} step={0.002} display={(v) => `${Math.round(v * 1000)}`} ids={ids} apply={(x, v) => (x.text!.size = v)} />
      <div className="field-row" style={{ marginBottom: 10 }}>
        <span className="hint" style={{ width: 70 }}>
          Color
        </span>
        <input type="color" value={t.color} onChange={(e) => set({ color: e.target.value })} />
      </div>
      <div className="field-row" style={{ marginBottom: 10 }}>
        <label className="field-row" style={{ width: 70 }}>
          <input type="checkbox" checked={t.outline} onChange={(e) => set({ outline: e.target.checked })} /> Outline
        </label>
        <input type="color" value={t.outlineColor} onChange={(e) => set({ outlineColor: e.target.value })} />
      </div>
      <div className="field-row" style={{ marginBottom: 10 }}>
        <label className="field-row" style={{ width: 70 }}>
          <input type="checkbox" checked={t.box} onChange={(e) => set({ box: e.target.checked })} /> Box
        </label>
        <input type="color" value={t.boxColor} onChange={(e) => set({ boxColor: e.target.value })} />
      </div>
      {t.box && <Slider label="Box opacity" value={t.boxOpacity} min={0} max={1} step={0.01} display={pct} ids={ids} apply={(x, v) => (x.text!.boxOpacity = v)} />}
      <Toggle label="Drop shadow" checked={t.shadow} onChange={(v) => set({ shadow: v })} />
      <div className="section">
        <h4>Position</h4>
        <div className="chips" style={{ marginBottom: 10 }}>
          <button onClick={() => set({ x: 0.5, y: 0.13 })}>Top</button>
          <button onClick={() => set({ x: 0.5, y: 0.5 })}>Middle</button>
          <button onClick={() => set({ x: 0.5, y: 0.85 })}>Bottom</button>
        </div>
        <p className="hint">Or drag the text box in the preview. Drag its corner to make it bigger.</p>
      </div>
      <div className="section">
        <h4>Fade</h4>
        <Toggle
          label="Fade in and out"
          checked={c.transIn.type !== 'none'}
          onChange={(v) =>
            ed.once((x) => {
              x.transIn = { type: v ? 'fade' : 'none', duration: 0.2 }
              x.transOut = { type: v ? 'fade' : 'none', duration: 0.2 }
            })
          }
        />
      </div>
    </>
  )
}

function BlurInspector({ c }: { c: Clip }): React.JSX.Element {
  const ids = [c.id]
  const b = c.blurBox!
  return (
    <>
      <p className="hint">Drag the box in the preview to cover what you want hidden (a name, an address, a notification…). Drag the corner to resize.</p>
      <Slider label="Blur strength" value={b.amount} min={2} max={60} ids={ids} apply={(x, v) => (x.blurBox!.amount = v)} />
      <Slider label="Width" value={b.w} min={0.02} max={1} step={0.005} display={pct} ids={ids} apply={(x, v) => (x.blurBox!.w = v)} />
      <Slider label="Height" value={b.h} min={0.02} max={1} step={0.005} display={pct} ids={ids} apply={(x, v) => (x.blurBox!.h = v)} />
    </>
  )
}

// ------------------------------------------------------------------ audio

function AudioInspector({ clips }: { clips: Clip[] }): React.JSX.Element {
  const ids = clips.map((c) => c.id)
  const c = clips[0]
  const a = c.audio!
  const project = useStore((s) => s.project)
  const track = project.tracks.find((t) => t.id === c.trackId)
  const ed = useLiveEdit(ids)
  const moveTo = (role: TrackRole): void => {
    ed.once((x, p) => {
      x.trackId = p.tracks.find((t) => t.role === role)!.id
    })
  }
  return (
    <>
      <p className="hint" style={{ marginTop: 0 }}>
        {clips.length === 1 ? c.name : `${clips.length} sound clips`} · on <b>{track?.name}</b>
      </p>
      <div className="field">
        <div className="field-label">Put on track</div>
        <div className="seg">
          {(
            [
              ['clip', 'Clip'],
              ['voice', 'Voice'],
              ['music', 'Music'],
              ['sfx', 'SFX']
            ] as [TrackRole, string][]
          ).map(([r, l]) => (
            <button key={r} className={track?.role === r ? 'active' : ''} style={{ flex: 1 }} onClick={() => moveTo(r)}>
              {l}
            </button>
          ))}
        </div>
      </div>
      <Slider label="Volume" value={a.volume} min={0} max={2} step={0.01} display={pct} ids={ids} apply={(x, v) => (x.audio!.volume = v)} />
      <Slider label="Fade in" value={a.fadeIn} min={0} max={10} step={0.1} display={secs} ids={ids} apply={(x, v) => (x.audio!.fadeIn = Math.min(v, clipDuration(x)))} />
      <Slider label="Fade out" value={a.fadeOut} min={0} max={10} step={0.1} display={secs} ids={ids} apply={(x, v) => (x.audio!.fadeOut = Math.min(v, clipDuration(x)))} />
      <div className="chips" style={{ marginBottom: 12 }}>
        <button onClick={() => ed.once((x) => (x.audio!.volume = 0))}>Silence</button>
        <button onClick={() => ed.once((x) => Object.assign(x.audio!, { fadeIn: 1, fadeOut: 2 }))}>Smooth fades</button>
        <button onClick={() => ed.once((x) => Object.assign(x.audio!, { volume: 1, fadeIn: 0, fadeOut: 0 }))}>Reset</button>
      </div>
      <div className="section">
        <h4>Clean up</h4>
        <Toggle
          label="Remove background noise"
          hint="Reduces hiss, hum, fans and room noise"
          checked={a.denoise}
          onChange={(v) => void applyAudioCleanup(ids, { denoise: v })}
        />
        <Toggle
          label="Make voice clearer"
          hint="Removes rumble, adds clarity and evens out loud and quiet parts"
          checked={a.enhance}
          onChange={(v) => void applyAudioCleanup(ids, { enhance: v })}
        />
        <p className="hint">Best used on your voice recording. The original file is never changed.</p>
      </div>
      <SpeedControls clips={linkedToo(clips)} />
    </>
  )
}

function Mixer(): React.JSX.Element {
  const project = useStore((s) => s.project)
  const updateTrack = useStore((s) => s.updateTrack)
  const tracks = project.tracks.filter((t) => t.kind === 'audio')
  const ducking = project.ducking
  return (
    <div className="section" style={{ marginTop: 16 }}>
      <h4>Mixer</h4>
      <div className="mixer">
        {tracks.map((t) => (
          <div key={t.id} className="strip">
            <div className="nm">{t.name}</div>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                className="fader"
                type="range"
                min={0}
                max={200}
                value={Math.round(t.volume * 100)}
                onMouseDown={() => useStore.getState().commit(() => undefined)}
                onChange={(e) =>
                  useStore.setState((s) => ({
                    project: { ...s.project, tracks: s.project.tracks.map((x) => (x.id === t.id ? { ...x, volume: Number(e.target.value) / 100 } : x)) },
                    dirty: true
                  }))
                }
              />
              <Meter trackId={t.id} />
            </div>
            <div className="vol">{Math.round(t.volume * 100)}%</div>
            <div style={{ display: 'flex', gap: 3 }}>
              <button className={`icon ${t.muted ? 'on' : ''}`} style={{ padding: '1px 5px', minWidth: 0 }} onClick={() => updateTrack(t.id, { muted: !t.muted })}>
                M
              </button>
              <button className={`icon ${t.solo ? 'on' : ''}`} style={{ padding: '1px 5px', minWidth: 0 }} onClick={() => updateTrack(t.id, { solo: !t.solo })}>
                S
              </button>
            </div>
          </div>
        ))}
        <div className="strip" style={{ background: '#2b2c33' }}>
          <div className="nm">Master</div>
          <Meter trackId={null} />
          <div className="vol">output</div>
        </div>
      </div>
      <div className="section">
        <h4>Auto-ducking</h4>
        <Toggle
          label="Lower music while I'm talking"
          hint="Music and other sounds dip automatically whenever there's sound on the Voice track"
          checked={ducking.enabled}
          onChange={(v) => useStore.getState().commit((p) => (p.ducking.enabled = v))}
        />
        {ducking.enabled && (
          <div className="field">
            <label>
              <span>How much to lower</span>
              <span>{pct(ducking.amount)}</span>
            </label>
            <input
              type="range"
              min={0.1}
              max={0.95}
              step={0.01}
              value={ducking.amount}
              onMouseDown={() => useStore.getState().commit(() => undefined)}
              onChange={(e) =>
                useStore.setState((s) => ({ project: { ...s.project, ducking: { ...s.project.ducking, amount: Number(e.target.value) } }, dirty: true }))
              }
            />
          </div>
        )}
        <p className="hint">Put your commentary on the Voice track and your music on the Music track for this to work.</p>
      </div>
    </div>
  )
}

function Meter({ trackId }: { trackId: string | null }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let raf = 0
    const buf = new Float32Array(1024)
    let level = 0
    const loop = (): void => {
      const an = trackId ? engine.trackAnalyser(trackId) : engine.masterAnalyser
      let peak = 0
      if (an && useTime.getState().playing) {
        an.getFloatTimeDomainData(buf)
        for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i]))
      }
      const db = peak > 0 ? 20 * Math.log10(peak) : -60
      const target = Math.max(0, Math.min(1, (db + 48) / 48))
      level = target > level ? target : level * 0.92
      if (ref.current) ref.current.style.height = `${level * 100}%`
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [trackId])
  return (
    <div className="meter">
      <div ref={ref} />
    </div>
  )
}

// ------------------------------------------------------------------ effects

function EffectsInspector({ clips }: { clips: Clip[] }): React.JSX.Element {
  const ids = clips.map((c) => c.id)
  const c = clips[0]
  const ed = useLiveEdit(ids)
  const visual = clips.filter((x) => x.effects)
  const e = visual[0]?.effects
  const vids = visual.map((x) => x.id)
  return (
    <>
      <div className="section" style={{ borderTop: 'none', marginTop: 0, paddingTop: 0 }}>
        <h4>Transition in</h4>
        <Seg
          value={c.transIn.type}
          options={
            c.type === 'text' || c.type === 'blur'
              ? [
                  ['none', 'Cut'],
                  ['fade', 'Fade']
                ]
              : [
                  ['none', 'Cut'],
                  ['fade', 'From black'],
                  ['cross', 'Crossfade']
                ]
          }
          onChange={(v) => ed.once((x) => (x.transIn = { type: x.type === 'text' && v === 'cross' ? 'fade' : v, duration: x.transIn.duration || 0.5 }))}
        />
        {c.transIn.type !== 'none' && (
          <Slider label="Length" value={c.transIn.duration} min={0.1} max={3} step={0.1} display={secs} ids={ids} apply={(x, v) => (x.transIn.duration = v)} />
        )}
        {c.transIn.type === 'cross' && <p className="hint">Blends from the clip before this one on the same track.</p>}
        <h4>Transition out</h4>
        <Seg
          value={c.transOut.type === 'cross' ? 'fade' : c.transOut.type}
          options={[
            ['none', 'Cut'],
            ['fade', c.type === 'text' ? 'Fade' : 'To black']
          ]}
          onChange={(v) => ed.once((x) => (x.transOut = { type: v, duration: x.transOut.duration || 0.5 }))}
        />
        {c.transOut.type !== 'none' && (
          <Slider label="Length" value={c.transOut.duration} min={0.1} max={3} step={0.1} display={secs} ids={ids} apply={(x, v) => (x.transOut.duration = v)} />
        )}
      </div>
      {e && (
        <>
          <div className="section">
            <h4>Zoom</h4>
            <Slider label="Zoom" value={e.zoom} min={1} max={3} step={0.01} display={pct} ids={vids} apply={(x, v) => (x.effects!.zoom = v)} />
            <Toggle label="Slowly zoom during the clip" checked={e.zoomAnimate} onChange={(v) => ed.once((x) => x.effects && (x.effects.zoomAnimate = v))} />
            {e.zoomAnimate && <Slider label="Zoom at the end" value={e.zoomEnd} min={1} max={3} step={0.01} display={pct} ids={vids} apply={(x, v) => (x.effects!.zoomEnd = v)} />}
            {(e.zoom !== 1 || e.zoomAnimate) && <p className="hint">Drag the yellow circle in the preview to choose where to zoom in.</p>}
          </div>
          <div className="section">
            <h4>Color</h4>
            <Slider label="Brightness" value={e.brightness} min={-100} max={100} ids={vids} apply={(x, v) => (x.effects!.brightness = v)} />
            <Slider label="Contrast" value={e.contrast} min={0} max={200} display={(v) => `${v}%`} ids={vids} apply={(x, v) => (x.effects!.contrast = v)} />
            <Slider label="Saturation" value={e.saturation} min={0} max={200} display={(v) => `${v}%`} ids={vids} apply={(x, v) => (x.effects!.saturation = v)} />
            <Toggle label="Black & white" checked={e.grayscale} onChange={(v) => ed.once((x) => x.effects && (x.effects.grayscale = v))} />
          </div>
          <div className="section">
            <h4>Blur & shake</h4>
            <Slider label="Blur" value={e.blur} min={0} max={50} ids={vids} apply={(x, v) => (x.effects!.blur = v)} />
            <Slider label="Camera shake" value={e.shake} min={0} max={100} ids={vids} apply={(x, v) => (x.effects!.shake = v)} />
          </div>
          <button style={{ marginTop: 8 }} onClick={() => ed.once((x) => x.effects && (x.effects = defaultEffects()))}>
            Reset all effects
          </button>
        </>
      )}
    </>
  )
}

const SPEEDS: [number, string][] = [
  [0.25, '¼×'],
  [0.5, '½×'],
  [0.75, '¾×'],
  [1, '1×'],
  [1.5, '1.5×'],
  [2, '2×'],
  [4, '4×']
]

/** Speed and reverse, shared by the Video and Audio workspaces. */
export function SpeedControls({ clips }: { clips: Clip[] }): React.JSX.Element | null {
  const timed = clips.filter((c) => c.type === 'video' || c.type === 'audio')
  const ids = timed.map((c) => c.id)
  const [custom, setCustom] = useState<number | null>(null)
  if (!timed.length) return null
  const speed = clipSpeed(timed[0])
  const reversed = timed.every((c) => !!c.reverse)
  const shown = custom ?? speed
  return (
    <div className="section">
      <h4>Speed & direction</h4>
      <div className="chips" style={{ marginBottom: 10 }}>
        {SPEEDS.map(([v, l]) => (
          <button key={v} className={Math.abs(speed - v) < 0.001 ? 'on' : ''} onClick={() => setSpeed(ids, v)} title={v < 1 ? 'Slow motion' : v > 1 ? 'Fast forward' : 'Normal speed'}>
            {l}
          </button>
        ))}
      </div>
      <div className="field">
        <label>
          <span>Custom speed</span>
          <span>{Math.round(shown * 100)}%</span>
        </label>
        <input
          type="range"
          min={-2}
          max={2}
          step={0.01}
          value={Math.log2(shown)}
          onChange={(e) => setCustom(Math.round(Math.pow(2, Number(e.target.value)) * 100) / 100)}
          onPointerUp={() => {
            if (custom !== null) setSpeed(ids, custom)
            setCustom(null)
          }}
        />
      </div>
      <button className={reversed ? 'on' : ''} onClick={() => void setReverse(ids, !reversed)} title="Play the clip backwards">
        ◀◀ {reversed ? 'Reversed (click to undo)' : 'Reverse'}
      </button>
      <p className="hint">
        {timed.some((c) => c.linkId) ? 'Linked video and sound change together. ' : ''}Slowing down makes the clip longer on the timeline; speeding up makes it shorter.
      </p>
    </div>
  )
}
