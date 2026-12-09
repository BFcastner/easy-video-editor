import { create } from 'zustand'
import {
  clipDuration,
  clipEnd,
  defaultAudio,
  defaultEffects,
  defaultVisual,
  noTransition,
  projectDuration,
  sourceAt,
  type Clip,
  type Format,
  type MediaItem,
  type Project,
  type TextStyle,
  type Track,
  type TrackRole
} from '@shared/types'
import { textPreset } from './engine/text'

export type Workspace = 'video' | 'audio' | 'effects' | 'record'

export const uid = (): string => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)
const clone = <T,>(v: T): T => structuredClone(v)
const EPS = 1e-4

const ROLE_NAMES: Record<TrackRole, string> = {
  main: 'Main video',
  overlay: 'Overlay',
  text: 'Text & captions',
  clip: 'Clip sound',
  voice: 'Voice',
  music: 'Music',
  sfx: 'Sound effects'
}

export function makeTrack(role: TrackRole, n = 1): Track {
  const kind = role === 'main' || role === 'overlay' || role === 'text' ? 'video' : 'audio'
  return {
    id: uid(),
    name: n > 1 ? `${ROLE_NAMES[role]} ${n}` : ROLE_NAMES[role],
    kind,
    role,
    muted: false,
    solo: false,
    hidden: false,
    volume: role === 'music' ? 0.6 : 1
  }
}

export function newProject(format: Format = 'landscape'): Project {
  return {
    version: 1,
    name: 'Untitled project',
    format,
    tracks: [makeTrack('text'), makeTrack('overlay'), makeTrack('main'), makeTrack('clip'), makeTrack('voice'), makeTrack('music'), makeTrack('sfx')],
    clips: [],
    media: [],
    markers: [],
    ducking: { enabled: true, amount: 0.65 },
    magnetic: true
  }
}

// ---------------------------------------------------------------- helpers on a project

export const mainTrack = (p: Project): Track => p.tracks.find((t) => t.role === 'main')!
export const trackOf = (p: Project, c: Clip): Track | undefined => p.tracks.find((t) => t.id === c.trackId)
export const isMain = (p: Project, c: Clip): boolean => trackOf(p, c)?.role === 'main'
export const linkedOf = (p: Project, c: Clip): Clip[] => (c.linkId ? p.clips.filter((o) => o.linkId === c.linkId && o.id !== c.id) : [])

function overlaps(p: Project, c: Clip, trackId: string): boolean {
  return p.clips.some((o) => o.id !== c.id && o.trackId === trackId && o.start < clipEnd(c) - EPS && clipEnd(o) > c.start + EPS)
}

/** Put a clip on its track or, if that spot is taken, on another free track of the same role. */
function placeFree(p: Project, c: Clip): void {
  const t = trackOf(p, c)
  if (!t || t.role === 'main') return
  // Sound linked to a main-track clip follows that clip; it is placed after packing.
  if (linkedOf(p, c).some((o) => trackOf(p, o)?.role === 'main')) return
  if (!overlaps(p, c, t.id)) return
  const same = p.tracks.filter((x) => x.role === t.role)
  for (const x of same) {
    if (!overlaps(p, c, x.id)) {
      c.trackId = x.id
      return
    }
  }
  const nt = makeTrack(t.role, same.length + 1)
  const idx = p.tracks.indexOf(t)
  // video tracks stack upward, audio tracks downward
  p.tracks.splice(t.kind === 'video' ? idx : idx + 1, 0, nt)
  c.trackId = nt.id
}

/** Magnetic main track: close gaps, and move linked sound along with each clip. */
export function packMain(p: Project): void {
  if (!p.magnetic) return
  const main = mainTrack(p)
  const clips = p.clips.filter((c) => c.trackId === main.id).sort((a, b) => a.start - b.start)
  let t = 0
  const moved = new Set<string>()
  for (const c of clips) {
    const delta = t - c.start
    if (Math.abs(delta) > 1e-9) {
      c.start = t
      for (const l of linkedOf(p, c)) {
        if (!moved.has(l.id) && l.trackId !== main.id) {
          l.start = Math.max(0, l.start + delta)
          moved.add(l.id)
        }
      }
    }
    t += clipDuration(c)
  }
}

function normalize(p: Project): void {
  packMain(p)
  for (const c of p.clips) c.start = Math.max(0, c.start)
  // drop empty extra tracks (keep the first track of each role)
  const seen = new Set<string>()
  p.tracks = p.tracks.filter((t) => {
    const first = !seen.has(t.role)
    seen.add(t.role)
    return first || p.clips.some((c) => c.trackId === t.id)
  })
}

function splitClipAt(p: Project, c: Clip, t: number): Clip | null {
  if (t <= c.start + 0.02 || t >= clipEnd(c) - 0.02) return null
  const offset = t - c.start
  const cut = sourceAt(c, offset)
  const right: Clip = { ...clone(c), id: uid(), start: t, transIn: noTransition() }
  if (c.type === 'video' || c.type === 'audio') {
    if (c.reverse) {
      right.out = cut
      c.in = cut
    } else {
      right.in = cut
      c.out = cut
    }
  } else {
    right.in = c.in + offset
    c.out = c.in + offset
  }
  c.transOut = noTransition()
  p.clips.push(right)
  return right
}

function newClipsForMedia(p: Project, m: MediaItem, trackId: string, start: number): Clip[] {
  const track = p.tracks.find((t) => t.id === trackId)!
  const out: Clip[] = []
  if (m.type === 'audio') {
    out.push({
      id: uid(), trackId, type: 'audio', name: m.name, mediaId: m.id, start, in: 0, out: m.duration,
      transIn: noTransition(), transOut: noTransition(), audio: defaultAudio()
    })
    return out
  }
  const linkId = m.type === 'video' && m.hasAudio ? uid() : undefined
  const visual = defaultVisual()
  if (track.role === 'overlay') {
    visual.scale = 0.4
    visual.x = 0.75
    visual.y = 0.28
  }
  const v: Clip = {
    id: uid(), trackId, type: m.type === 'image' ? 'image' : 'video', name: m.name, mediaId: m.id, start,
    in: 0, out: m.type === 'image' ? 5 : m.duration, linkId, visual, effects: defaultEffects(),
    transIn: noTransition(), transOut: noTransition()
  }
  out.push(v)
  if (linkId) {
    const clipTrack = p.tracks.find((t) => t.role === 'clip')!
    out.push({
      id: uid(), trackId: clipTrack.id, type: 'audio', name: m.name, mediaId: m.id, start, in: 0, out: m.duration, linkId,
      transIn: noTransition(), transOut: noTransition(), audio: defaultAudio()
    })
  }
  return out
}

/** Nearest gap between main-track clips to time t (for inserting). */
function mainBoundary(p: Project, t: number): number {
  const main = mainTrack(p)
  const clips = p.clips.filter((c) => c.trackId === main.id)
  let best = 0
  let bestD = Infinity
  const cands = [0, ...clips.map(clipEnd)]
  for (const b of cands) {
    if (Math.abs(b - t) < bestD) {
      bestD = Math.abs(b - t)
      best = b
    }
  }
  return best
}

// ---------------------------------------------------------------- waveform cache

export const peaksCache = new Map<string, Float32Array>()
const peaksLoading = new Set<string>()

// ---------------------------------------------------------------- store

interface Gesture {
  base: Project
  baseSelection: string[]
}

interface State {
  project: Project
  projectPath: string | null
  dirty: boolean
  workspace: Workspace
  selection: string[]
  anchorId: string | null
  clipboard: Clip[]
  pxPerSec: number
  snapping: boolean
  linkedSelection: boolean
  past: Project[]
  future: Project[]
  busy: string | null
  toast: string | null
  peaksVersion: number
  importing: Record<string, number>
  gesture: Gesture | null
  exportOpen: boolean

  setWorkspace: (w: Workspace) => void
  commit: (fn: (p: Project) => void) => void
  beginGesture: () => void
  updateGesture: (fn: (p: Project) => void) => void
  endGesture: (fn?: (p: Project) => void) => void
  cancelGesture: () => void
  undo: () => void
  redo: () => void
  setToast: (msg: string | null) => void
  setBusy: (msg: string | null) => void

  loadProject: (p: Project, path: string | null) => void
  importPaths: (paths: string[]) => Promise<MediaItem[]>
  ensurePeaks: (path: string) => void
  addMedia: (mediaId: string, opts: { trackId?: string; time?: number; mode: 'drop' | 'playhead' | 'append' }) => void
  removeMedia: (mediaId: string) => void
  addRecording: (videoId: string, micId?: string, deskId?: string) => void

  select: (id: string, mode: 'replace' | 'toggle' | 'range' | 'single') => void
  setSelection: (ids: string[]) => void
  selectAll: () => void
  deleteSelected: () => void
  splitAt: (t: number) => void
  copy: () => void
  cut: () => void
  paste: (t: number) => void
  duplicate: () => void
  updateClips: (ids: string[], fn: (c: Clip, p: Project) => void) => void
  toggleLink: () => void
  addText: (style: TextStyle, t: number) => void
  addBlurBox: (t: number) => void
  addMarker: (t: number) => void
  updateTrack: (id: string, patch: Partial<Track>) => void
  addTrack: (role: TrackRole) => void
  setFormat: (f: Format) => void
  setPxPerSec: (v: number) => void
  setSnapping: (v: boolean) => void
  setLinkedSelection: (v: boolean) => void
  setExportOpen: (v: boolean) => void
}

export const useStore = create<State>((set, get) => ({
  project: newProject(),
  projectPath: null,
  dirty: false,
  workspace: 'video',
  selection: [],
  anchorId: null,
  clipboard: [],
  pxPerSec: 60,
  snapping: true,
  linkedSelection: true,
  past: [],
  future: [],
  busy: null,
  toast: null,
  peaksVersion: 0,
  importing: {},
  gesture: null,
  exportOpen: false,

  setWorkspace: (w) => set({ workspace: w }),

  commit: (fn) => {
    const { project, past } = get()
    const next = clone(project)
    fn(next)
    normalize(next)
    const ids = new Set(next.clips.map((c) => c.id))
    set({
      project: next,
      past: [...past.slice(-150), project],
      future: [],
      dirty: true,
      selection: get().selection.filter((id) => ids.has(id))
    })
  },

  beginGesture: () => set({ gesture: { base: get().project, baseSelection: get().selection } }),
  updateGesture: (fn) => {
    const g = get().gesture
    if (!g) return
    const next = clone(g.base)
    fn(next)
    normalize(next)
    set({ project: next })
  },
  endGesture: (fn) => {
    const g = get().gesture
    if (!g) return
    const next = clone(g.base)
    if (fn) fn(next)
    normalize(next)
    const changed = JSON.stringify(next.clips) !== JSON.stringify(g.base.clips) || next.tracks.length !== g.base.tracks.length
    if (changed) set({ project: next, past: [...get().past.slice(-150), g.base], future: [], dirty: true, gesture: null })
    else set({ project: g.base, gesture: null })
  },
  cancelGesture: () => {
    const g = get().gesture
    if (g) set({ project: g.base, gesture: null })
  },

  undo: () => {
    const { past, project, future } = get()
    if (!past.length) return
    set({ project: past[past.length - 1], past: past.slice(0, -1), future: [project, ...future], dirty: true })
  },
  redo: () => {
    const { past, project, future } = get()
    if (!future.length) return
    set({ project: future[0], future: future.slice(1), past: [...past, project], dirty: true })
  },
  setToast: (msg) => {
    set({ toast: msg })
    if (msg) setTimeout(() => get().toast === msg && set({ toast: null }), 3500)
  },
  setBusy: (msg) => set({ busy: msg }),

  loadProject: (p, path) => {
    set({ project: p, projectPath: path, dirty: false, past: [], future: [], selection: [], anchorId: null })
    for (const m of p.media) if (m.hasAudio) get().ensurePeaks(m.path)
  },

  importPaths: async (paths) => {
    const added: MediaItem[] = []
    for (const path of paths) {
      const existing = get().project.media.find((m) => m.path === path)
      if (existing) {
        added.push(existing)
        continue
      }
      set({ importing: { ...get().importing, [path]: 0 } })
      try {
        const r = await window.api.analyze(path)
        const info = r.info
        if (!info.hasVideo && !info.hasAudio) throw new Error('No video or sound found in this file')
        const m: MediaItem = {
          id: uid(),
          name: r.name,
          path,
          playPath: r.playPath,
          type: info.isImage ? 'image' : info.hasVideo ? 'video' : 'audio',
          duration: info.duration,
          width: info.width,
          height: info.height,
          hasAudio: info.hasAudio,
          hasVideo: info.hasVideo && !!info.width,
          thumbStrip: r.thumbs?.path,
          thumbCount: r.thumbs?.count
        }
        // Media list changes are not part of undo history.
        const p = clone(get().project)
        p.media.push(m)
        set({ project: p, dirty: true })
        added.push(m)
        if (m.hasAudio) get().ensurePeaks(m.path)
      } catch (e) {
        get().setToast(`Couldn't import ${path.split(/[\\/]/).pop()}: ${(e as Error).message.split('\n')[0].slice(0, 140)}`)
      } finally {
        const imp = { ...get().importing }
        delete imp[path]
        set({ importing: imp })
      }
    }
    return added
  },

  ensurePeaks: (path) => {
    if (peaksCache.has(path) || peaksLoading.has(path)) return
    peaksLoading.add(path)
    window.api
      .waveform(path)
      .then((buf) => {
        peaksCache.set(path, new Float32Array(buf))
        set({ peaksVersion: get().peaksVersion + 1 })
      })
      .catch(() => undefined)
      .finally(() => peaksLoading.delete(path))
  },

  addMedia: (mediaId, opts) => {
    const { project } = get()
    const m = project.media.find((x) => x.id === mediaId)
    if (!m) return
    let newIds: string[] = []
    get().commit((p) => {
      let trackId = opts.trackId
      const targetTrack = trackId ? p.tracks.find((t) => t.id === trackId) : undefined
      // Pick a sensible track when none (or an incompatible one) was given.
      if (!targetTrack || (m.type === 'audio') !== (targetTrack.kind === 'audio') || (targetTrack.role === 'text' && m.type !== 'image')) {
        trackId = m.type === 'audio' ? p.tracks.find((t) => t.role === 'music')!.id : mainTrack(p).id
      }
      const track = p.tracks.find((t) => t.id === trackId)!
      let start = opts.time ?? 0
      if (track.role === 'main') {
        if (opts.mode === 'append') start = projectDurationOf(p, track.id)
        else if (opts.mode === 'playhead') {
          const under = p.clips.find((c) => c.trackId === track.id && c.start < start - 0.02 && clipEnd(c) > start + 0.02)
          if (under) {
            const right = splitClipAt(p, under, start)
            for (const l of linkedOf(p, under)) {
              const r2 = splitClipAt(p, l, start)
              if (r2 && right) r2.linkId = right.linkId = uid()
            }
          }
        } else start = mainBoundary(p, start)
        start -= EPS // sort before the clip that currently starts here
      } else if (opts.mode === 'append') {
        start = projectDurationOf(p, track.id)
      }
      const clips = newClipsForMedia(p, m, track.id, track.role === 'main' ? start : Math.max(0, start))
      p.clips.push(...clips)
      for (const c of clips) placeFree(p, c)
      newIds = clips.map((c) => c.id)
    })
    set({ selection: newIds, anchorId: newIds[0] ?? null })
  },

  addRecording: (videoId, micId, deskId) => {
    const p0 = get().project
    const v = p0.media.find((m) => m.id === videoId)
    if (!v) return
    let newIds: string[] = []
    get().commit((p) => {
      const main = mainTrack(p)
      const start = projectDurationOf(p, main.id)
      const linkId = micId || deskId ? uid() : undefined
      const vc: Clip = {
        id: uid(), trackId: main.id, type: 'video', name: v.name, mediaId: v.id, start, in: 0, out: v.duration, linkId,
        visual: defaultVisual(), effects: defaultEffects(), transIn: noTransition(), transOut: noTransition()
      }
      const clips: Clip[] = [vc]
      // Microphone goes on the Voice track, desktop/game sound on the Clip sound track, both linked to the video.
      for (const [id, role, name] of [
        [deskId, 'clip', 'Desktop sound'],
        [micId, 'voice', 'Microphone']
      ] as [string | undefined, TrackRole, string][]) {
        const m = id ? p.media.find((x) => x.id === id) : undefined
        if (!m) continue
        clips.push({
          id: uid(), trackId: p.tracks.find((t) => t.role === role)!.id, type: 'audio', name, mediaId: m.id, start,
          in: 0, out: Math.min(m.duration || v.duration, v.duration), linkId, transIn: noTransition(), transOut: noTransition(), audio: defaultAudio()
        })
      }
      p.clips.push(...clips)
      newIds = clips.map((c) => c.id)
    })
    set({ selection: newIds, anchorId: newIds[0] ?? null })
  },

  removeMedia: (mediaId) => {
    const used = get().project.clips.some((c) => c.mediaId === mediaId)
    get().commit((p) => {
      p.clips = p.clips.filter((c) => c.mediaId !== mediaId)
      p.media = p.media.filter((m) => m.id !== mediaId)
    })
    if (used) get().setToast('Removed the file and its clips from the timeline (Ctrl+Z to undo)')
  },

  select: (id, mode) => {
    const { project: p, selection, linkedSelection, anchorId } = get()
    const c = p.clips.find((x) => x.id === id)
    if (!c) return
    const withLinks = (ids: string[]): string[] => {
      if (!linkedSelection || mode === 'single') return ids
      const out = new Set(ids)
      for (const i of ids) {
        const cc = p.clips.find((x) => x.id === i)
        if (cc) for (const l of linkedOf(p, cc)) out.add(l.id)
      }
      return [...out]
    }
    if (mode === 'replace' || mode === 'single') {
      set({ selection: withLinks([id]), anchorId: id })
    } else if (mode === 'toggle') {
      const has = selection.includes(id)
      const group = withLinks([id])
      set({ selection: has ? selection.filter((s) => !group.includes(s)) : [...new Set([...selection, ...group])], anchorId: id })
    } else {
      const anchor = p.clips.find((x) => x.id === anchorId)
      if (!anchor) {
        set({ selection: withLinks([id]), anchorId: id })
        return
      }
      const ti = (cl: Clip): number => p.tracks.findIndex((t) => t.id === cl.trackId)
      const [t0, t1] = [Math.min(ti(anchor), ti(c)), Math.max(ti(anchor), ti(c))]
      const from = Math.min(anchor.start, c.start)
      const to = Math.max(anchor.start, c.start)
      const ids = p.clips.filter((x) => ti(x) >= t0 && ti(x) <= t1 && x.start >= from - EPS && x.start <= to + EPS).map((x) => x.id)
      set({ selection: withLinks(ids) })
    }
  },
  setSelection: (ids) => set({ selection: ids }),
  selectAll: () => set({ selection: get().project.clips.map((c) => c.id) }),

  deleteSelected: () => {
    const sel = new Set(get().selection)
    if (!sel.size) return
    get().commit((p) => {
      p.clips = p.clips.filter((c) => !sel.has(c.id))
    })
    set({ selection: [] })
  },

  splitAt: (t) => {
    const { selection, project } = get()
    let targets = project.clips.filter((c) => selection.includes(c.id) && c.start < t && clipEnd(c) > t)
    if (!targets.length) targets = project.clips.filter((c) => c.start < t && clipEnd(c) > t)
    if (!targets.length) return
    const ids = new Set(targets.map((c) => c.id))
    // Keep linked partners together.
    for (const c of targets) for (const l of linkedOf(project, c)) if (l.start < t && clipEnd(l) > t) ids.add(l.id)
    get().commit((p) => {
      const newLink = new Map<string, string>()
      for (const c of p.clips.filter((x) => ids.has(x.id))) {
        const right = splitClipAt(p, c, t)
        if (right && c.linkId) {
          if (!newLink.has(c.linkId)) newLink.set(c.linkId, uid())
          right.linkId = newLink.get(c.linkId)
        }
      }
    })
  },

  copy: () => {
    const { project, selection } = get()
    const clips = project.clips.filter((c) => selection.includes(c.id))
    set({ clipboard: clone(clips) })
    if (clips.length) get().setToast(`Copied ${clips.length} clip${clips.length > 1 ? 's' : ''}`)
  },
  cut: () => {
    get().copy()
    get().deleteSelected()
  },
  paste: (t) => {
    const { clipboard } = get()
    if (!clipboard.length) return
    const minStart = Math.min(...clipboard.map((c) => c.start))
    let newIds: string[] = []
    get().commit((p) => {
      const links = new Map<string, string>()
      const main = mainTrack(p)
      const pasted = clone(clipboard).map((c) => {
        c.id = uid()
        if (c.linkId) {
          if (!links.has(c.linkId)) links.set(c.linkId, uid())
          c.linkId = links.get(c.linkId)
        }
        if (!p.tracks.some((tr) => tr.id === c.trackId)) {
          const role: TrackRole = c.type === 'audio' ? 'music' : c.type === 'text' ? 'text' : 'overlay'
          c.trackId = p.tracks.find((tr) => tr.role === role)!.id
        }
        c.start = t + (c.start - minStart)
        return c
      })
      const hasMain = pasted.some((c) => c.trackId === main.id)
      if (hasMain) {
        // Insert into the main track at the playhead, splitting a clip if needed.
        const under = p.clips.find((c) => c.trackId === main.id && c.start < t - 0.02 && clipEnd(c) > t + 0.02)
        let at = t
        if (under) {
          const right = splitClipAt(p, under, t)
          for (const l of linkedOf(p, under)) {
            const r2 = splitClipAt(p, l, t)
            if (r2 && right) r2.linkId = right.linkId = uid()
          }
        } else at = mainBoundary(p, t)
        const mainPasted = pasted.filter((c) => c.trackId === main.id).sort((a, b) => a.start - b.start)
                const shift = at - t
        let k = 0
        for (const c of pasted) c.start += shift
        for (const c of mainPasted) c.start = at - EPS + k++ * 1e-7
        // move linked partners to match their main clip
        for (const c of mainPasted) {
          for (const o of pasted) if (o !== c && o.linkId && o.linkId === c.linkId) o.start = c.start
        }
      }
      p.clips.push(...pasted)
      for (const c of pasted) placeFree(p, c)
      newIds = pasted.map((c) => c.id)
    })
    set({ selection: newIds })
  },
  duplicate: () => {
    const { project, selection } = get()
    const clips = project.clips.filter((c) => selection.includes(c.id))
    if (!clips.length) return
    const end = Math.max(...clips.map(clipEnd))
    set({ clipboard: clone(clips) })
    get().paste(end)
  },

  updateClips: (ids, fn) => {
    if (!ids.length) return
    get().commit((p) => {
      for (const c of p.clips) if (ids.includes(c.id)) fn(c, p)
    })
  },

  toggleLink: () => {
    const { project, selection } = get()
    const sel = project.clips.filter((c) => selection.includes(c.id))
    if (!sel.length) return
    const anyLinked = sel.some((c) => c.linkId)
    get().commit((p) => {
      const chosen = p.clips.filter((c) => selection.includes(c.id))
      if (anyLinked) for (const c of chosen) delete c.linkId
      else {
        const id = uid()
        for (const c of chosen) c.linkId = id
      }
    })
    get().setToast(anyLinked ? 'Unlinked: video and sound now move separately' : 'Linked: these clips now move together')
  },

  addText: (style, t) => {
    let id = ''
    get().commit((p) => {
      const track = p.tracks.find((x) => x.role === 'text')!
      const c: Clip = {
        id: uid(), trackId: track.id, type: 'text', name: 'Text', start: t, in: 0, out: 3,
        transIn: { type: 'fade', duration: 0.2 }, transOut: { type: 'fade', duration: 0.2 }, text: textPreset(style)
      }
      p.clips.push(c)
      placeFree(p, c)
      id = c.id
    })
    set({ selection: [id], anchorId: id })
  },

  addBlurBox: (t) => {
    let id = ''
    get().commit((p) => {
      const track = p.tracks.find((x) => x.role === 'overlay')!
      const c: Clip = {
        id: uid(), trackId: track.id, type: 'blur', name: 'Blur box', start: t, in: 0, out: 3,
        transIn: noTransition(), transOut: noTransition(), blurBox: { x: 0.5, y: 0.5, w: 0.3, h: 0.2, amount: 20 }
      }
      p.clips.push(c)
      placeFree(p, c)
      id = c.id
    })
    set({ selection: [id], anchorId: id, workspace: 'video' })
  },

  addMarker: (t) => {
    get().commit((p) => {
      const existing = p.markers.findIndex((m) => Math.abs(m - t) < 0.05)
      if (existing >= 0) p.markers.splice(existing, 1)
      else p.markers.push(t)
    })
  },

  updateTrack: (id, patch) => get().commit((p) => Object.assign(p.tracks.find((t) => t.id === id)!, patch)),
  addTrack: (role) =>
    get().commit((p) => {
      const same = p.tracks.filter((t) => t.role === role)
      const last = same[same.length - 1]
      const t = makeTrack(role, same.length + 1)
      const idx = p.tracks.indexOf(last)
      p.tracks.splice(t.kind === 'video' ? idx : idx + 1, 0, t)
    }),
  setFormat: (f) => get().commit((p) => (p.format = f)),
  setPxPerSec: (v) => set({ pxPerSec: Math.min(600, Math.max(2, v)) }),
  setSnapping: (v) => set({ snapping: v }),
  setLinkedSelection: (v) => set({ linkedSelection: v }),
  setExportOpen: (v) => set({ exportOpen: v })
}))

function projectDurationOf(p: Project, trackId: string): number {
  let d = 0
  for (const c of p.clips) if (c.trackId === trackId) d = Math.max(d, clipEnd(c))
  return d
}

export { projectDuration }

// ---------------------------------------------------------------- playback time (separate so it can update every frame)

interface TimeState {
  t: number
  playing: boolean
  rate: number
  setT: (t: number) => void
}
export const useTime = create<TimeState>((set) => ({
  t: 0,
  playing: false,
  rate: 1,
  setT: (t) => set({ t: Math.max(0, t) })
}))
