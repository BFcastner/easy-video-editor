import type { Project } from '@shared/types'
import { newProject, useStore } from './store'
import { useTime } from './store'

function serialize(p: Project): string {
  return JSON.stringify(p, null, 1)
}

export async function saveProject(saveAs = false): Promise<boolean> {
  const { project, projectPath } = useStore.getState()
  const path = await window.api.saveProject(serialize(project), projectPath, saveAs)
  if (!path) return false
  const name = path.split(/[\\/]/).pop()!.replace(/\.evproj$/i, '')
  const p = { ...project, name }
  await window.api.saveProject(serialize(p), path, false)
  useStore.setState({ project: p, projectPath: path, dirty: false })
  await clearAutosave()
  useStore.getState().setToast(`Saved ${name}`)
  return true
}

async function confirmDiscard(): Promise<boolean> {
  if (!useStore.getState().dirty) return true
  return window.confirm('You have unsaved changes. Continue without saving?')
}

async function relink(p: Project): Promise<Project> {
  for (const m of p.media) {
    if (await window.api.exists(m.path)) {
      if (m.playPath !== m.path && !(await window.api.exists(m.playPath))) {
        const r = await window.api.analyze(m.path)
        m.playPath = r.playPath
      }
      continue
    }
    const found = await window.api.locateFile(m.name)
    if (found) {
      m.path = found
      const r = await window.api.analyze(found)
      m.playPath = r.playPath
      m.thumbStrip = r.thumbs?.path
      m.thumbCount = r.thumbs?.count
    }
  }
  for (const c of p.clips) {
    if (c.reverse && !(await window.api.exists(c.reverse.path))) {
      const m = p.media.find((x) => x.id === c.mediaId)
      if (m) {
        const src = c.type === 'audio' ? m.path : m.path
        try {
          c.reverse.path = await window.api.reverse(src, c.reverse.srcIn, c.reverse.srcOut, c.type === 'audio' ? 'audio' : 'video')
        } catch {
          delete c.reverse
        }
      }
    }
    if (c.audio?.processedPath && !(await window.api.exists(c.audio.processedPath))) {
      delete c.audio.processedPath
      delete c.audio.processedKey
    }
  }
  return p
}

export async function openProject(path?: string): Promise<void> {
  if (!(await confirmDiscard())) return
  const r = await window.api.openProject(path)
  if (!r) return
  try {
    const p = JSON.parse(r.json) as Project
    if (p.version !== 1 || !Array.isArray(p.clips)) throw new Error('Not a project file')
    useStore.getState().setBusy('Opening project…')
    await relink(p)
    useStore.getState().loadProject(p, r.path)
    useTime.setState({ t: 0, playing: false })
    await reprocessAudio()
  } catch (e) {
    useStore.getState().setToast(`Couldn't open project: ${(e as Error).message}`)
  } finally {
    useStore.getState().setBusy(null)
  }
}

export async function newProjectAction(): Promise<void> {
  if (!(await confirmDiscard())) return
  useStore.getState().loadProject(newProject(useStore.getState().project.format), null)
  useTime.setState({ t: 0, playing: false })
}

export async function restoreAutosave(): Promise<boolean> {
  const json = await window.api.readAutosave()
  if (!json) return false
  try {
    const p = JSON.parse(json) as Project & { __path?: string | null }
    if (!p.clips?.length) return false
    const path = p.__path ?? null
    delete p.__path
    await relink(p)
    useStore.getState().loadProject(p, path)
    useStore.setState({ dirty: true })
    await reprocessAudio()
    return true
  } catch {
    return false
  }
}

/** Re-create any cleaned-up audio that is missing (e.g. after moving to another PC). */
export async function reprocessAudio(): Promise<void> {
  const { project } = useStore.getState()
  const todo = project.clips.filter((c) => c.audio && (c.audio.denoise || c.audio.enhance) && !c.audio.processedPath)
  if (!todo.length) return
  await applyAudioCleanup(
    todo.map((c) => c.id),
    {},
    true
  )
}

/** Turn noise removal / voice enhancement on or off for clips, creating cleaned audio as needed. */
export async function applyAudioCleanup(ids: string[], patch: { denoise?: boolean; enhance?: boolean }, silent = false): Promise<void> {
  const st = useStore.getState()
  const p = st.project
  const clips = p.clips.filter((c) => ids.includes(c.id) && c.audio)
  if (!clips.length) return
  const results = new Map<string, { path?: string; key: string }>()
  try {
    st.setBusy('Cleaning up audio… this can take a moment for long recordings')
    for (const c of clips) {
      const denoise = patch.denoise ?? c.audio!.denoise
      const enhance = patch.enhance ?? c.audio!.enhance
      const m = p.media.find((x) => x.id === c.mediaId)
      if (!m) continue
      const key = `${denoise}-${enhance}`
      if (!denoise && !enhance) {
        results.set(c.id, { key })
        continue
      }
      const path = await window.api.cleanAudio(m.path, denoise, enhance)
      results.set(c.id, { path, key })
    }
  } catch (e) {
    st.setToast(`Audio clean-up failed: ${(e as Error).message.slice(0, 160)}`)
    return
  } finally {
    st.setBusy(null)
  }
  const apply = (c: import('@shared/types').Clip): void => {
    const r = results.get(c.id)
    if (!r || !c.audio) return
    if (patch.denoise !== undefined) c.audio.denoise = patch.denoise
    if (patch.enhance !== undefined) c.audio.enhance = patch.enhance
    c.audio.processedPath = r.path
    c.audio.processedKey = r.path ? r.key : undefined
  }
  if (silent) {
    const np = structuredClone(useStore.getState().project)
    np.clips.forEach(apply)
    useStore.setState({ project: np })
  } else useStore.getState().updateClips(ids, apply)
  await refreshReversedAudio(ids)
}

export function startAutosave(): void {
  setInterval(() => {
    const { dirty, project, projectPath } = useStore.getState()
    if (dirty && project.clips.length) void window.api.autosave(JSON.stringify({ ...project, __path: projectPath }))
  }, 30000)
}

export async function clearAutosave(): Promise<void> {
  await window.api.autosave(JSON.stringify({ clips: [] }))
}

const timedClip = (c: import('@shared/types').Clip): boolean => c.type === 'video' || c.type === 'audio'

/** Change the playback speed of video and sound clips. */
export function setSpeed(ids: string[], speed: number): void {
  const st = useStore.getState()
  const targets = st.project.clips.filter((c) => ids.includes(c.id) && timedClip(c))
  if (!targets.length) {
    st.setToast('Select a video or sound clip first')
    return
  }
  st.updateClips(
    targets.map((c) => c.id),
    (c) => {
      c.speed = speed
      // keep fades and transitions within the new length
      const d = (c.out - c.in) / speed
      if (c.audio) {
        c.audio.fadeIn = Math.min(c.audio.fadeIn, d)
        c.audio.fadeOut = Math.min(c.audio.fadeOut, d)
      }
    }
  )
}

async function makeReverse(c: import('@shared/types').Clip, p: Project): Promise<import('@shared/types').ReverseInfo | undefined> {
  const m = p.media.find((x) => x.id === c.mediaId)
  if (!m) return undefined
  const src = c.type === 'audio' ? c.audio?.processedPath || m.path : m.path
  const path = await window.api.reverse(src, c.in, c.out, c.type === 'audio' ? 'audio' : 'video')
  return { path, srcIn: c.in, srcOut: c.out }
}

/** Make clips play backwards (or forwards again). */
export async function setReverse(ids: string[], on: boolean): Promise<void> {
  const st = useStore.getState()
  const p = st.project
  const targets = p.clips.filter((c) => ids.includes(c.id) && timedClip(c))
  if (!targets.length) {
    st.setToast('Select a video or sound clip first')
    return
  }
  const made = new Map<string, import('@shared/types').ReverseInfo>()
  if (on) {
    const long = targets.some((c) => c.out - c.in > 120)
    st.setBusy(long ? 'Preparing the reversed clip… long clips can take a few minutes' : 'Preparing the reversed clip…')
    try {
      for (const c of targets) {
        if (c.reverse) continue
        const r = await makeReverse(c, p)
        if (r) made.set(c.id, r)
      }
    } catch (e) {
      st.setToast(`Couldn't reverse: ${(e as Error).message.slice(0, 160)}`)
      return
    } finally {
      st.setBusy(null)
    }
  }
  useStore.getState().updateClips(
    targets.map((c) => c.id),
    (c) => {
      if (!on) delete c.reverse
      else if (made.has(c.id)) c.reverse = made.get(c.id)
    }
  )
}

/** Re-make reversed sound after its clean-up settings change. */
export async function refreshReversedAudio(ids: string[]): Promise<void> {
  const p = useStore.getState().project
  const targets = p.clips.filter((c) => ids.includes(c.id) && c.type === 'audio' && c.reverse)
  if (!targets.length) return
  const made = new Map<string, import('@shared/types').ReverseInfo>()
  useStore.getState().setBusy('Updating the reversed sound…')
  try {
    for (const c of targets) {
      const r = await makeReverse({ ...c, in: c.reverse!.srcIn, out: c.reverse!.srcOut }, p)
      if (r) made.set(c.id, r)
    }
  } finally {
    useStore.getState().setBusy(null)
  }
  const np = structuredClone(useStore.getState().project)
  for (const c of np.clips) if (made.has(c.id)) c.reverse = made.get(c.id)
  useStore.setState({ project: np })
}
