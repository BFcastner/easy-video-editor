import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { linkedOf, peaksCache, uid, useStore, useTime, projectDuration } from '../store'
import { engine, mediaUrl } from '../engine/preview'
import { clipDuration, clipEnd, clipSpeed, sourceAt, type Clip, type Project, type Track, type TrackRole } from '@shared/types'
import { TEXT_STYLES } from '../engine/text'
import { fmtDur } from '../util'

const EPS = 1e-4
const HEAD_W = 190

function laneHeight(t: Track, workspace: string): number {
  if (workspace === 'audio') return t.kind === 'audio' ? 74 : 30
  if (t.kind === 'video') return t.role === 'main' ? 70 : 46
  return 38
}

const ROLE_COLOR: Record<TrackRole, string> = {
  main: 'var(--video)',
  overlay: 'var(--image)',
  text: 'var(--text-clip)',
  clip: 'var(--clip-audio)',
  voice: 'var(--voice)',
  music: 'var(--music)',
  sfx: 'var(--sfx)'
}

/** Snap a time to nearby edges, the playhead and markers. */
function snapper(p: Project, exclude: Set<string>, pps: number, enabled: boolean): (t: number) => { t: number; snapped: boolean } {
  const pts: number[] = [0, useTime.getState().t, ...p.markers]
  for (const c of p.clips) if (!exclude.has(c.id)) pts.push(c.start, clipEnd(c))
  const thr = 8 / pps
  return (t) => {
    if (!enabled) return { t, snapped: false }
    let best = t
    let bd = thr
    for (const x of pts) {
      const d = Math.abs(x - t)
      if (d < bd) {
        bd = d
        best = x
      }
    }
    return { t: best, snapped: best !== t }
  }
}

function canGoOnTrack(c: Clip, t: Track): boolean {
  if (c.type === 'audio') return t.kind === 'audio'
  if (t.kind !== 'video') return false
  if (t.role === 'main') return c.type === 'video' || c.type === 'image'
  return true
}

/** Apply a drag-move of a group of clips (pure: works on a fresh copy of the project). */
function applyMove(p: Project, ids: Set<string>, primaryId: string, dt: number, targetTrackId: string | null): void {
  const main = p.tracks.find((t) => t.role === 'main')!
  const primary = p.clips.find((c) => c.id === primaryId)
  if (!primary) return
  const moving = p.clips.filter((c) => ids.has(c.id))
  const target = targetTrackId ? p.tracks.find((t) => t.id === targetTrackId) : undefined
  const sourceTracks = new Set(moving.map((c) => c.trackId))
  // Changing track only when dragging clips from a single track (plus their linked sound).
  const primaryTrackClips = moving.filter((c) => c.trackId === primary.trackId)
  const switching = target && target.id !== primary.trackId && primaryTrackClips.every((c) => canGoOnTrack(c, target)) ? target : null
  if (switching) for (const c of primaryTrackClips) c.trackId = switching.id

  const mainMoving = moving.filter((c) => c.trackId === main.id)
  const handled = new Set<string>()
  if (mainMoving.length && p.magnetic) {
    // Reorder on the main track: find where the dragged clips land.
    const others = p.clips.filter((c) => c.trackId === main.id && !ids.has(c.id)).sort((a, b) => a.start - b.start)
    const lead = mainMoving.includes(primary) ? primary : mainMoving[0]
    const dropAt = lead.start + dt
    let boundary = others.length ? clipEnd(others[others.length - 1]) : 0
    for (const o of others) {
      if (dropAt < o.start + clipDuration(o) / 2) {
        boundary = o.start
        break
      }
    }
    mainMoving.sort((a, b) => a.start - b.start)
    let k = 0
    for (const c of mainMoving) {
      const fake = boundary - EPS + k++ * 1e-7
      const delta = fake - c.start
      for (const l of linkedOf(p, c)) {
        if (l.trackId !== main.id) {
          l.start += delta
          handled.add(l.id)
        }
      }
      c.start = fake
      handled.add(c.id)
    }
  }
  for (const c of moving) {
    if (handled.has(c.id)) continue
    c.start = Math.max(0, c.start + dt)
  }
  void sourceTracks
}

function resolveOverlaps(p: Project, ids: Set<string>): void {
  // After a drop, move clips that now overlap something onto a free track of the same kind.
  for (const c of p.clips) {
    if (!ids.has(c.id)) continue
    const t = p.tracks.find((x) => x.id === c.trackId)
    if (!t || t.role === 'main') continue
    const clash = (trackId: string): boolean =>
      p.clips.some((o) => o.id !== c.id && o.trackId === trackId && o.start < clipEnd(c) - EPS && clipEnd(o) > c.start + EPS)
    if (!clash(t.id)) continue
    const same = p.tracks.filter((x) => x.role === t.role)
    const free = same.find((x) => !clash(x.id))
    if (free) c.trackId = free.id
    else {
      const nt: Track = { ...t, id: uid(), name: `${t.name.replace(/ \d+$/, '')} ${same.length + 1}`, muted: false, solo: false, hidden: false }
      const idx = p.tracks.indexOf(t)
      p.tracks.splice(t.kind === 'video' ? idx : idx + 1, 0, nt)
      c.trackId = nt.id
    }
  }
}

function applyTrim(p: Project, ids: Set<string>, edge: 'l' | 'r', d: number): void {
  const media = new Map(p.media.map((m) => [m.id, m]))
  const clips = p.clips.filter((c) => ids.has(c.id))
  // Clamp the change so every clip stays valid.
  let lo = -Infinity
  let hi = Infinity
  for (const c of clips) {
    const timed = c.type === 'video' || c.type === 'audio'
    const m = c.mediaId ? media.get(c.mediaId) : undefined
    const dur = clipDuration(c)
    const sp = clipSpeed(c)
    // How far the source can extend at each end (a reversed clip only has its prepared range).
    const minSrc = c.reverse ? c.reverse.srcIn : 0
    const maxSrc = c.reverse ? c.reverse.srcOut : m?.duration ?? Infinity
    const roomBefore = c.reverse ? maxSrc - c.out : c.in - minSrc // at the left edge
    const roomAfter = c.reverse ? c.in - minSrc : maxSrc - c.out // at the right edge
    if (edge === 'l') {
      hi = Math.min(hi, dur - 0.1)
      lo = Math.max(lo, -c.start)
      if (timed) lo = Math.max(lo, -roomBefore / sp)
    } else {
      lo = Math.max(lo, -(dur - 0.1))
      if (timed) hi = Math.min(hi, roomAfter / sp)
    }
  }
  const dd = Math.max(lo, Math.min(hi, d))
  for (const c of clips) {
    const timed = c.type === 'video' || c.type === 'audio'
    const sd = dd * clipSpeed(c)
    if (edge === 'l') {
      c.start += dd
      if (!timed) c.out -= dd
      else if (c.reverse) c.out -= sd
      else c.in += sd
    } else if (!timed) c.out += dd
    else if (c.reverse) c.in -= sd
    else c.out += sd
  }
}

export function Timeline(): React.JSX.Element {
  const project = useStore((s) => s.project)
  const workspace = useStore((s) => s.workspace)
  const pps = useStore((s) => s.pxPerSec)
  const selection = useStore((s) => s.selection)
  const snapping = useStore((s) => s.snapping)
  const linkedSelection = useStore((s) => s.linkedSelection)
  const st = useStore.getState()
  const scrollRef = useRef<HTMLDivElement>(null)
  const headsRef = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ left: 0, width: 1200 })
  const [snapLine, setSnapLine] = useState<number | null>(null)
  const [dropHint, setDropHint] = useState<{ trackId: string; t: number } | null>(null)
  const [addMenu, setAddMenu] = useState<null | 'text' | 'track'>(null)

  const dur = projectDuration(project)
  const totalW = Math.max(view.width, (dur + 30) * pps)
  const sel = new Set(selection)

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const update = (): void => setView({ left: el.scrollLeft, width: el.clientWidth })
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Keep the playhead in view while playing.
  useEffect(
    () =>
      useTime.subscribe((s) => {
        const el = scrollRef.current
        if (!el || !s.playing) return
        const x = s.t * useStore.getState().pxPerSec
        if (x > el.scrollLeft + el.clientWidth - 40 || x < el.scrollLeft) el.scrollLeft = Math.max(0, x - 80)
      }),
    []
  )

  const onScroll = (): void => {
    const el = scrollRef.current!
    if (headsRef.current) headsRef.current.scrollTop = el.scrollTop
    setView({ left: el.scrollLeft, width: el.clientWidth })
  }

  const onWheel = (e: React.WheelEvent): void => {
    const el = scrollRef.current!
    if (e.ctrlKey) {
      const rect = el.getBoundingClientRect()
      const mx = e.clientX - rect.left
      const tAt = (el.scrollLeft + mx) / pps
      const next = Math.min(600, Math.max(2, pps * (e.deltaY < 0 ? 1.2 : 1 / 1.2)))
      st.setPxPerSec(next)
      requestAnimationFrame(() => (el.scrollLeft = tAt * next - mx))
    } else if (!e.shiftKey) {
      el.scrollLeft += e.deltaY + e.deltaX
    } else {
      el.scrollTop += e.deltaY
    }
  }

  const timeAtClientX = (clientX: number): number => {
    const el = scrollRef.current!
    return Math.max(0, (clientX - el.getBoundingClientRect().left + el.scrollLeft) / pps)
  }
  const trackAtClientY = (clientY: number): Track | null => {
    const lanes = scrollRef.current?.querySelectorAll<HTMLElement>('.tl-lane')
    if (!lanes) return null
    for (const l of lanes) {
      const r = l.getBoundingClientRect()
      if (clientY >= r.top && clientY < r.bottom) return project.tracks.find((t) => t.id === l.dataset.track) || null
    }
    return null
  }

  // ---- ruler scrubbing
  const onRulerDown = (e: React.MouseEvent): void => {
    engine.pause()
    engine.seek(timeAtClientX(e.clientX))
    const move = (ev: MouseEvent): void => engine.seek(timeAtClientX(ev.clientX))
    const up = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  // ---- clip move
  const onClipDown = (e: React.MouseEvent, c: Clip): void => {
    if (e.button !== 0) return
    e.stopPropagation()
    const s = useStore.getState()
    const already = s.selection.includes(c.id)
    if (e.ctrlKey || e.metaKey) s.select(c.id, 'toggle')
    else if (e.shiftKey) s.select(c.id, 'range')
    else if (e.altKey) s.select(c.id, 'single')
    else if (!already) s.select(c.id, 'replace')
    if (e.ctrlKey || e.metaKey) return
    const ids = new Set(useStore.getState().selection)
    if (!ids.has(c.id)) return
    const x0 = e.clientX
    let started = false
    const base = s.project
    const snap = snapper(base, ids, pps, s.snapping)
    const dur0 = clipDuration(c)
    let last: { dt: number; track: string | null } = { dt: 0, track: null }
    const compute = (ev: MouseEvent): { dt: number; track: string | null } => {
      let dt = (ev.clientX - x0) / pps
      const a = snap(c.start + dt)
      const b = snap(c.start + dt + dur0)
      if (a.snapped && (!b.snapped || Math.abs(a.t - (c.start + dt)) <= Math.abs(b.t - (c.start + dt + dur0)))) {
        dt = a.t - c.start
        setSnapLine(a.t)
      } else if (b.snapped) {
        dt = b.t - dur0 - c.start
        setSnapLine(b.t)
      } else setSnapLine(null)
      dt = Math.max(dt, -Math.min(...base.clips.filter((x) => ids.has(x.id)).map((x) => x.start)))
      const tr = trackAtClientY(ev.clientY)
      return { dt, track: tr ? tr.id : null }
    }
    const move = (ev: MouseEvent): void => {
      if (!started) {
        if (Math.abs(ev.clientX - x0) < 4 && !trackAtClientY(ev.clientY)) return
        if (Math.abs(ev.clientX - x0) < 4 && trackAtClientY(ev.clientY)?.id === c.trackId) return
        started = true
        useStore.getState().beginGesture()
      }
      last = compute(ev)
      useStore.getState().updateGesture((p) => applyMove(p, ids, c.id, last.dt, last.track))
    }
    const up = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      setSnapLine(null)
      if (!started) {
        if (already && !e.shiftKey && !e.altKey) useStore.getState().select(c.id, 'replace')
        return
      }
      useStore.getState().endGesture((p) => {
        applyMove(p, ids, c.id, last.dt, last.track)
        resolveOverlaps(p, ids)
      })
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  // ---- trimming
  const onEdgeDown = (e: React.MouseEvent, c: Clip, edge: 'l' | 'r'): void => {
    if (e.button !== 0) return
    e.stopPropagation()
    const s = useStore.getState()
    const ids = new Set<string>([c.id])
    if (s.linkedSelection && !e.altKey) {
      for (const l of linkedOf(s.project, c)) {
        const aligned = edge === 'l' ? Math.abs(l.start - c.start) < 0.02 : Math.abs(clipEnd(l) - clipEnd(c)) < 0.02
        if (aligned) ids.add(l.id)
      }
    }
    if (!s.selection.includes(c.id)) s.setSelection([...ids])
    const x0 = e.clientX
    const snap = snapper(s.project, ids, pps, s.snapping)
    s.beginGesture()
    let d = 0
    const move = (ev: MouseEvent): void => {
      d = (ev.clientX - x0) / pps
      const edgeT = edge === 'l' ? c.start + d : clipEnd(c) + d
      const sn = snap(edgeT)
      if (sn.snapped) {
        d = sn.t - (edge === 'l' ? c.start : clipEnd(c))
        setSnapLine(sn.t)
      } else setSnapLine(null)
      useStore.getState().updateGesture((p) => applyTrim(p, ids, edge, d))
    }
    const up = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      setSnapLine(null)
      useStore.getState().endGesture((p) => applyTrim(p, ids, edge, d))
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  // ---- drops from the media panel or from Windows Explorer
  const onLaneDragOver = (e: React.DragEvent, track: Track): void => {
    e.preventDefault()
    let t = timeAtClientX(e.clientX)
    if (track.role === 'main') {
      const clips = project.clips.filter((c) => c.trackId === track.id)
      const edges = [0, ...clips.map(clipEnd)]
      t = edges.reduce((a, b) => (Math.abs(b - t) < Math.abs(a - t) ? b : a), 0)
    } else t = snapper(project, new Set(), pps, snapping)(t).t
    setDropHint({ trackId: track.id, t })
  }
  const onLaneDrop = async (e: React.DragEvent, track: Track): Promise<void> => {
    e.preventDefault()
    e.stopPropagation()
    setDropHint(null)
    const t = dropHint?.t ?? timeAtClientX(e.clientX)
    const mediaId = e.dataTransfer.getData('application/x-media')
    if (mediaId) {
      st.addMedia(mediaId, { trackId: track.id, time: t, mode: 'drop' })
      return
    }
    const files = [...e.dataTransfer.files].map((f) => window.api.pathForFile(f)).filter(Boolean)
    if (!files.length) return
    const items = await useStore.getState().importPaths(files)
    let at = t
    for (const m of items) {
      useStore.getState().addMedia(m.id, { trackId: track.id, time: at, mode: track.role === 'main' ? 'drop' : 'drop' })
      at += m.type === 'image' ? 5 : m.duration
    }
  }

  // ---- ruler ticks
  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200]
  const step = steps.find((s) => s * pps >= 80) || 1200
  const t0 = Math.floor(view.left / pps / step) * step
  const t1 = (view.left + view.width) / pps + step
  const ticks: number[] = []
  for (let x = t0; x <= t1; x += step) ticks.push(Math.round(x * 1000) / 1000)

  const selectedClips = project.clips.filter((c) => sel.has(c.id))
  const anyLinked = selectedClips.some((c) => c.linkId)

  return (
    <div className="timeline">
      <div className="tl-toolbar">
        <button title="Split at playhead (S)" onClick={() => st.splitAt(useTime.getState().t)}>
          ✂ Split
        </button>
        <button title="Delete selected (Delete)" disabled={!selection.length} onClick={() => st.deleteSelected()}>
          🗑 Delete
        </button>
        <div className="sep" />
        <div style={{ position: 'relative' }}>
          <button title="Add text or captions (T)" onClick={() => setAddMenu(addMenu === 'text' ? null : 'text')}>
            T Add text ▾
          </button>
          {addMenu === 'text' && (
            <div className="popmenu" onMouseLeave={() => setAddMenu(null)} style={popStyle}>
              {TEXT_STYLES.map((s) => (
                <button
                  key={s.id}
                  className="ghost"
                  style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 0 }}
                  onClick={() => {
                    st.addText(s.id, useTime.getState().t)
                    setAddMenu(null)
                  }}
                >
                  <b>{s.label}</b>
                  <span className="hint">{s.hint}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <button title="Hide part of the screen with a blur box" onClick={() => st.addBlurBox(useTime.getState().t)}>
          ▦ Blur box
        </button>
        <div style={{ position: 'relative' }}>
          <button title="Add another track" onClick={() => setAddMenu(addMenu === 'track' ? null : 'track')}>
            ＋ Track ▾
          </button>
          {addMenu === 'track' && (
            <div onMouseLeave={() => setAddMenu(null)} style={popStyle}>
              {(
                [
                  ['overlay', 'Overlay (picture-in-picture)'],
                  ['text', 'Text track'],
                  ['voice', 'Voice track'],
                  ['music', 'Music track'],
                  ['sfx', 'Sound effects track']
                ] as [TrackRole, string][]
              ).map(([r, l]) => (
                <button
                  key={r}
                  className="ghost"
                  onClick={() => {
                    st.addTrack(r)
                    setAddMenu(null)
                  }}
                >
                  {l}
                </button>
              ))}
            </div>
          )}
        </div>
        <button
          title={anyLinked ? 'Unlink: move video and its sound separately' : 'Link selected clips so they move together'}
          disabled={selectedClips.length === 0}
          onClick={() => st.toggleLink()}
        >
          {anyLinked ? '⛓ Unlink' : '🔗 Link'}
        </button>
        <span className="spacer" />
        <button className={snapping ? 'on' : ''} title="Snap clips to edges and playhead (N)" onClick={() => st.setSnapping(!snapping)}>
          🧲 Snap
        </button>
        <button
          className={linkedSelection ? 'on' : ''}
          title="When on, clicking a video also selects its sound"
          onClick={() => st.setLinkedSelection(!linkedSelection)}
        >
          ⛓ Linked select
        </button>
        <button
          className={project.magnetic ? 'on' : ''}
          title="Magnetic main track: clips close gaps automatically and you can drop clips in between"
          onClick={() => st.commit((p) => (p.magnetic = !p.magnetic))}
        >
          ⇤⇥ Magnetic
        </button>
        <div className="sep" />
        <button className="icon ghost" title="Zoom out (−)" onClick={() => st.setPxPerSec(pps / 1.4)}>
          −
        </button>
        <input
          type="range"
          min={0}
          max={100}
          value={Math.round((Math.log(pps / 2) / Math.log(300)) * 100)}
          onChange={(e) => st.setPxPerSec(2 * Math.pow(300, Number(e.target.value) / 100))}
          style={{ width: 110 }}
        />
        <button className="icon ghost" title="Zoom in (+)" onClick={() => st.setPxPerSec(pps * 1.4)}>
          +
        </button>
        <button
          className="ghost"
          title="Fit the whole video in view"
          onClick={() => {
            const w = scrollRef.current?.clientWidth || 1000
            st.setPxPerSec((w - 40) / Math.max(5, dur))
          }}
        >
          Fit
        </button>
      </div>
      <div className="tl-body">
        <div className="tl-heads" ref={headsRef}>
          <div style={{ height: 26, borderBottom: '1px solid var(--line)', display: 'flex', alignItems: 'center', padding: '0 8px' }} className="hint">
            {fmtDur(dur)} total
          </div>
          {project.tracks.map((t) => (
            <TrackHead key={t.id} track={t} height={laneHeight(t, workspace)} />
          ))}
          <div style={{ height: 60 }} />
        </div>
        <div className="tl-scroll" ref={scrollRef} onScroll={onScroll} onWheel={onWheel}>
          <div style={{ width: totalW, position: 'relative', minHeight: '100%' }}>
            <div className="tl-ruler" onMouseDown={onRulerDown}>
              {ticks.map((x) => (
                <div key={x} className="tick" style={{ left: x * pps }}>
                  {fmtRuler(x, step)}
                </div>
              ))}
              {project.markers.map((m, i) => (
                <div
                  key={i}
                  className="marker"
                  style={{ left: m * pps }}
                  title="Marker (click to jump, M to remove)"
                  onMouseDown={(e) => {
                    e.stopPropagation()
                    engine.seek(m)
                  }}
                />
              ))}
            </div>
            {project.tracks.map((t) => (
              <div
                key={t.id}
                data-track={t.id}
                className={`tl-lane ${t.role === 'main' ? 'main' : ''} ${dropHint?.trackId === t.id ? 'drop' : ''}`}
                style={{ height: laneHeight(t, workspace), opacity: t.hidden || t.muted ? 0.5 : 1 }}
                onMouseDown={(e) => {
                  if (e.button !== 0 || e.ctrlKey || e.shiftKey) return
                  useStore.getState().setSelection([])
                  engine.pause()
                  engine.seek(timeAtClientX(e.clientX))
                }}
                onDragOver={(e) => onLaneDragOver(e, t)}
                onDragLeave={() => setDropHint(null)}
                onDrop={(e) => void onLaneDrop(e, t)}
              >
                {project.clips
                  .filter((c) => c.trackId === t.id)
                  .filter((c) => clipEnd(c) * pps >= view.left - 200 && c.start * pps <= view.left + view.width + 200)
                  .map((c) => (
                    <ClipView
                      key={c.id}
                      clip={c}
                      track={t}
                      project={project}
                      pps={pps}
                      height={laneHeight(t, workspace) - 4}
                      selected={sel.has(c.id)}
                      onDown={onClipDown}
                      onEdge={onEdgeDown}
                    />
                  ))}
                {dropHint?.trackId === t.id && <div className="insertline" style={{ left: dropHint.t * pps - 1, top: 0, bottom: 0 }} />}
              </div>
            ))}
            <div style={{ height: 60 }} />
            {snapLine !== null && <div className="snapline" style={{ left: snapLine * pps }} />}
            <Playhead pps={pps} />
          </div>
        </div>
      </div>
    </div>
  )
}

const popStyle: React.CSSProperties = {
  position: 'absolute',
  bottom: 34,
  left: 0,
  background: 'var(--panel2)',
  border: '1px solid var(--line)',
  borderRadius: 8,
  padding: 6,
  zIndex: 40,
  width: 240,
  display: 'flex',
  flexDirection: 'column',
  gap: 2
}

function fmtRuler(x: number, step: number): string {
  if (step < 1) return `${fmtDur(x)}.${Math.round((x % 1) * 10)}`
  return fmtDur(x)
}

function Playhead({ pps }: { pps: number }): React.JSX.Element {
  const t = useTime((s) => s.t)
  return <div className="playhead" style={{ left: t * pps - 1 }} />
}

function TrackHead({ track: t, height }: { track: Track; height: number }): React.JSX.Element {
  const updateTrack = useStore((s) => s.updateTrack)
  const compact = height < 40
  return (
    <div className="tl-head" style={{ height }}>
      <div className="row">
        <span className="sw" style={{ background: ROLE_COLOR[t.role] }} />
        <span className="nm" title={t.name}>
          {t.name}
        </span>
        {t.kind === 'video' ? (
          <button className={t.hidden ? 'on' : ''} title={t.hidden ? 'Show track' : 'Hide track'} onClick={() => updateTrack(t.id, { hidden: !t.hidden })}>
            {t.hidden ? '◌' : '👁'}
          </button>
        ) : (
          <>
            <button className={t.muted ? 'on' : ''} title="Mute" onClick={() => updateTrack(t.id, { muted: !t.muted })}>
              M
            </button>
            <button className={t.solo ? 'on' : ''} title="Solo (hear only this)" onClick={() => updateTrack(t.id, { solo: !t.solo })}>
              S
            </button>
          </>
        )}
      </div>
      {t.kind === 'audio' && !compact && (
        <div className="row" title="Track volume">
          <input
            type="range"
            min={0}
            max={200}
            value={Math.round(t.volume * 100)}
            onChange={(e) => useStore.setState((s) => ({ project: { ...s.project, tracks: s.project.tracks.map((x) => (x.id === t.id ? { ...x, volume: Number(e.target.value) / 100 } : x)) }, dirty: true }))}
            onMouseDown={() => useStore.getState().commit(() => undefined)}
          />
          <span className="hint" style={{ width: 34, textAlign: 'right' }}>
            {Math.round(t.volume * 100)}%
          </span>
        </div>
      )}
    </div>
  )
}

interface ClipViewProps {
  clip: Clip
  track: Track
  project: Project
  pps: number
  height: number
  selected: boolean
  onDown: (e: React.MouseEvent, c: Clip) => void
  onEdge: (e: React.MouseEvent, c: Clip, edge: 'l' | 'r') => void
}

const ClipView = memo(function ClipView({ clip: c, track, project, pps, height, selected, onDown, onEdge }: ClipViewProps): React.JSX.Element {
  const left = c.start * pps
  const width = Math.max(3, clipDuration(c) * pps)
  const m = c.mediaId ? project.media.find((x) => x.id === c.mediaId) : undefined
  const fx = c.effects
  const hasFx =
    !!fx && (fx.brightness !== 0 || fx.contrast !== 100 || fx.saturation !== 100 || fx.grayscale || fx.blur > 0 || fx.zoom !== 1 || fx.zoomAnimate || fx.shake > 0)
  const tags: string[] = []
  if (hasFx) tags.push('fx')
  if (clipSpeed(c) !== 1) tags.push(`${clipSpeed(c)}×`)
  if (c.reverse) tags.push('◀ rev')
  if (c.audio?.denoise) tags.push('clean')
  if (c.audio?.enhance) tags.push('voice+')
  if (c.audio && c.audio.volume !== 1) tags.push(`${Math.round(c.audio.volume * 100)}%`)
  const label = c.type === 'text' ? c.text?.text.split('\n')[0] || 'Text' : c.name
  return (
    <div
      className={`clip ${c.type} role-${track.role} ${selected ? 'sel' : ''}`}
      style={{ left, width, height }}
      onMouseDown={(e) => onDown(e, c)}
      onDoubleClick={() => {
        const st = useStore.getState()
        if (c.type === 'audio') st.setWorkspace('audio')
        else if (st.workspace === 'audio') st.setWorkspace('video')
      }}
      title={`${label}\n${fmtDur(clipDuration(c))}`}
    >
      {c.type === 'video' && m?.thumbStrip && height > 34 && <Thumbs c={c} strip={m.thumbStrip} count={m.thumbCount || 1} mediaDur={m.duration} pps={pps} height={height} width={width} />}
      {c.type === 'image' && m && height > 34 && (
        <div className="thumbs" style={{ backgroundImage: `url("${mediaUrl(m.path)}")`, backgroundSize: 'auto 100%', backgroundRepeat: 'repeat-x' }} />
      )}
      {c.type === 'audio' && m && <Wave c={c} path={m.path} pps={pps} height={height} width={width} />}
      <div className="label">
        {c.linkId && <span className="linkdot" title="Linked to its video/sound" />}
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</span>
        {tags.map((t) => (
          <span key={t} className="tag">
            {t}
          </span>
        ))}
      </div>
      {c.transIn.type !== 'none' && <div className={`tr in ${c.transIn.type === 'cross' ? 'cross' : ''}`} style={{ width: Math.min(width / 2, c.transIn.duration * pps) }} />}
      {c.transOut.type !== 'none' && <div className="tr out" style={{ width: Math.min(width / 2, c.transOut.duration * pps) }} />}
      {c.audio && c.audio.fadeIn > 0 && <div className="tr in" style={{ width: Math.min(width, c.audio.fadeIn * pps) }} />}
      {c.audio && c.audio.fadeOut > 0 && <div className="tr out" style={{ width: Math.min(width, c.audio.fadeOut * pps) }} />}
      {width > 18 && <div className="edge l" onMouseDown={(e) => onEdge(e, c, 'l')} />}
      {width > 18 && <div className="edge r" onMouseDown={(e) => onEdge(e, c, 'r')} />}
    </div>
  )
})

function Thumbs({ c, strip, count, mediaDur, pps, height, width }: { c: Clip; strip: string; count: number; mediaDur: number; pps: number; height: number; width: number }): React.JSX.Element {
  const tileW = (128 / 72) * height
  const n = Math.min(60, Math.ceil(width / tileW))
  const tiles = []
  for (let i = 0; i < n; i++) {
    const tt = sourceAt(c, ((i + 0.5) * tileW) / pps)
    const idx = Math.max(0, Math.min(count - 1, Math.floor((tt / Math.max(0.01, mediaDur)) * count)))
    tiles.push(
      <div
        key={i}
        style={{
          width: tileW,
          backgroundImage: `url("${mediaUrl(strip)}")`,
          backgroundSize: `${count * tileW}px ${height}px`,
          backgroundPosition: `${-idx * tileW}px 0`
        }}
      />
    )
  }
  return <div className="thumbs">{tiles}</div>
}

function Wave({ c, path, pps, height, width }: { c: Clip; path: string; pps: number; height: number; width: number }): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null)
  const version = useStore((s) => s.peaksVersion)
  const w = Math.min(4000, Math.max(1, Math.floor(width)))
  const h = Math.max(10, height - (height > 40 ? 16 : 4))
  useEffect(() => {
    const cv = ref.current
    const peaks = peaksCache.get(path)
    if (!cv) return
    const ctx = cv.getContext('2d')!
    ctx.clearRect(0, 0, w, h)
    if (!peaks) return
    ctx.fillStyle = 'rgba(255,255,255,0.75)'
    const dur = clipDuration(c)
    const vol = c.audio?.volume ?? 1
    for (let x = 0; x < w; x++) {
      const tl0 = (x / w) * dur
      const tl1 = ((x + 1) / w) * dur
      const s0 = sourceAt(c, tl0)
      const s1 = sourceAt(c, tl1)
      const i0 = Math.floor(Math.min(s0, s1) * 100)
      const i1 = Math.max(i0 + 1, Math.floor(Math.max(s0, s1) * 100))
      let mx = 0
      for (let i = i0; i < i1 && i < peaks.length; i++) if (peaks[i] > mx) mx = peaks[i]
      let g = vol
      if (c.audio && c.audio.fadeIn > 0) g *= Math.min(1, tl0 / c.audio.fadeIn)
      if (c.audio && c.audio.fadeOut > 0) g *= Math.min(1, (dur - tl0) / c.audio.fadeOut)
      const a = Math.min(1, mx * g) * h * 0.95
      ctx.fillRect(x, (h - a) / 2, 1, Math.max(1, a))
    }
  }, [c.in, c.out, c.speed, c.reverse, c.audio?.volume, c.audio?.fadeIn, c.audio?.fadeOut, w, h, version, path, pps])
  return <canvas className="wave" ref={ref} width={w} height={h} style={{ width, height: h }} />
}
