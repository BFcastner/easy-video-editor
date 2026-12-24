// Screen recorder (app window side): microphone and desktop sound capture with level meters,
// and the start / pause / stop logic. Video capture itself runs in FFmpeg in the main process.
import { create } from 'zustand'
import { useStore } from './store'

export type RecQuality = 'high' | 'medium' | 'small'

export interface RecDisplay {
  id: number
  label: string
  bounds: { x: number; y: number; width: number; height: number }
  scaleFactor: number
  physW: number
  physH: number
  outputIdx: number | null
  primary: boolean
}

export interface RecProbe {
  ok: boolean
  error?: string
  backend: string
  encoder: string
  encoderLabel: string
  gpu: boolean
  displays: RecDisplay[]
  smoothCapture: boolean
  gameMode: boolean
  driverTip?: string
  hotkeys: { toggle: string; pause: string; draw: string }
  overlayHidden: boolean
  platform: string
  cached: boolean
  checkedAt: number
}

export interface RecStats {
  busy: boolean
  lagMs: number
  recordedBytes: number
  freeBytes: number | null
  disk: 'ok' | 'low' | 'full'
}

export interface BenchResult {
  ok: boolean
  error?: string
  verdict?: 'smooth' | 'mostly' | 'struggling'
  fps?: number
  target?: number
  refresh?: number
  pageFps?: number
  width?: number
  height?: number
  encoderLabel?: string
  smoothCapture?: boolean
  mbPerMin?: number
  freeGB?: number | null
  minutesLeft?: number | null
  at?: number
  settingsKey?: string
}

export interface Area {
  x: number
  y: number
  w: number
  h: number
}

export interface RecSettings {
  target: 'screen' | 'area' | 'game'
  displayId: number | null
  area: Area | null
  areaDisplayId: number | null
  fps: 30 | 60
  quality: RecQuality
  drawMouse: boolean
  hideEditor: boolean
  gameIndicator: boolean
  micOn: boolean
  micDevice: string
  micGain: number
  deskOn: boolean
  deskGain: number
  addToTimeline: boolean
}

export type Phase = 'idle' | 'starting' | 'recording' | 'paused' | 'saving'

const DEFAULTS: RecSettings = {
  target: 'screen',
  displayId: null,
  area: null,
  areaDisplayId: null,
  fps: 60,
  quality: 'high',
  drawMouse: true,
  hideEditor: true,
  gameIndicator: true,
  micOn: true,
  micDevice: '',
  micGain: 1,
  deskOn: true,
  deskGain: 1,
  addToTimeline: true
}

function loadSettings(): RecSettings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('eve.rec.settings') || '{}') }
  } catch {
    return { ...DEFAULTS }
  }
}

interface RecState {
  probe: RecProbe | null
  probing: boolean
  settings: RecSettings
  phase: Phase
  elapsed: number // seconds recorded before the current stretch
  since: number // wall clock when the current stretch started (0 when not recording)
  micLevel: number
  deskLevel: number
  micDevices: { id: string; label: string }[]
  micError: string | null
  deskError: string | null
  error: string | null
  last: { video: string; mic?: string; desk?: string } | null
  hint: string | null // friendly instruction (not an error), e.g. "switch to your game"
  stats: RecStats | null
  bench: BenchResult | null
  benchRunning: boolean
  game: { title: string; exe: string; w: number; h: number } | null
  set: (patch: Partial<RecSettings>) => void
}

export const useRec = create<RecState>((set, get) => ({
  probe: null,
  probing: false,
  settings: loadSettings(),
  phase: 'idle',
  elapsed: 0,
  since: 0,
  micLevel: 0,
  deskLevel: 0,
  micDevices: [],
  micError: null,
  deskError: null,
  error: null,
  last: null,
  hint: null,
  stats: null,
  bench: null,
  benchRunning: false,
  game: null,
  set: (patch) => {
    const settings = { ...get().settings, ...patch }
    localStorage.setItem('eve.rec.settings', JSON.stringify(settings))
    set({ settings })
    if ('micGain' in patch && mic) mic.gain.gain.value = settings.micGain
    if ('deskGain' in patch && desk) desk.gain.gain.value = settings.deskGain
    if ('micOn' in patch || 'micDevice' in patch || 'deskOn' in patch) void syncSources()
  }
}))

// ---------------------------------------------------------------- sound sources

let ctx: AudioContext | null = null

class Source {
  gain: GainNode
  analyser: AnalyserNode
  dest: MediaStreamAudioDestinationNode
  private node: MediaStreamAudioSourceNode
  private buf: Float32Array<ArrayBuffer>
  constructor(
    public stream: MediaStream,
    gain: number,
    public key: string
  ) {
    const c = ctx!
    this.node = c.createMediaStreamSource(stream)
    this.gain = c.createGain()
    this.gain.gain.value = gain
    this.analyser = c.createAnalyser()
    this.analyser.fftSize = 1024
    this.dest = c.createMediaStreamDestination()
    this.dest.channelCount = 2
    this.node.connect(this.gain)
    this.gain.connect(this.analyser)
    this.gain.connect(this.dest)
    this.buf = new Float32Array(this.analyser.fftSize)
  }
  level(): number {
    this.analyser.getFloatTimeDomainData(this.buf)
    let m = 0
    for (let i = 0; i < this.buf.length; i++) m = Math.max(m, Math.abs(this.buf[i]))
    return m
  }
  close(): void {
    this.node.disconnect()
    this.gain.disconnect()
    for (const t of this.stream.getTracks()) t.stop()
  }
}

let mic: Source | null = null
let desk: Source | null = null
let wantSources = false
let syncing: Promise<void> = Promise.resolve()

async function openMic(deviceId: string): Promise<Source> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      deviceId: deviceId ? { exact: deviceId } : undefined,
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false
    }
  })
  return new Source(stream, useRec.getState().settings.micGain, `mic:${deviceId}`)
}

async function openDesk(): Promise<Source> {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: true,
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
  })
  for (const t of stream.getVideoTracks()) {
    t.stop()
    stream.removeTrack(t)
  }
  if (!stream.getAudioTracks().length) throw new Error('No desktop sound available')
  return new Source(stream, useRec.getState().settings.deskGain, 'desk')
}

async function refreshDevices(): Promise<void> {
  try {
    const list = await navigator.mediaDevices.enumerateDevices()
    const mics = list
      .filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications')
      .map((d, i) => ({ id: d.deviceId, label: d.label || `Microphone ${i + 1}` }))
    useRec.setState({ micDevices: mics })
  } catch {
    /* ignore */
  }
}

/** Open or close the mic / desktop sound to match the settings (only while the recorder is in use). */
function syncSources(): Promise<void> {
  syncing = syncing.then(async () => {
    const st = useRec.getState()
    const s = st.settings
    const active = wantSources || st.phase !== 'idle'
    if (!ctx && active) ctx = new AudioContext({ sampleRate: 48000 })
    if (ctx?.state === 'suspended') await ctx.resume().catch(() => undefined)

    const micKey = `mic:${s.micDevice}`
    if (mic && (!active || !s.micOn || mic.key !== micKey)) {
      mic.close()
      mic = null
    }
    if (active && s.micOn && !mic) {
      try {
        mic = await openMic(s.micDevice)
        useRec.setState({ micError: null })
        void refreshDevices()
      } catch (e) {
        useRec.setState({ micError: micMessage(e as Error) })
      }
    }
    if (desk && (!active || !s.deskOn)) {
      desk.close()
      desk = null
    }
    if (active && s.deskOn && !desk) {
      try {
        desk = await openDesk()
        useRec.setState({ deskError: null })
      } catch (e) {
        useRec.setState({ deskError: `Couldn't capture desktop sound (${(e as Error).message})` })
      }
    }
    if (!active && ctx) {
      void ctx.close()
      ctx = null
    }
  })
  return syncing
}

function micMessage(e: Error): string {
  if (e.name === 'NotFoundError' || e.name === 'OverconstrainedError') return 'No microphone found. Plug one in, or pick another.'
  if (e.name === 'NotAllowedError') return 'Windows blocked the microphone. Allow it in Settings › Privacy › Microphone.'
  return `Couldn't open the microphone (${e.message})`
}

let meterTimer: number | null = null
function meters(on: boolean): void {
  if (on && meterTimer === null) {
    meterTimer = window.setInterval(() => {
      const ml = mic ? mic.level() : 0
      const dl = desk ? desk.level() : 0
      const st = useRec.getState()
      // smooth fall-off so meters are easy to read
      useRec.setState({ micLevel: Math.max(ml, st.micLevel * 0.8), deskLevel: Math.max(dl, st.deskLevel * 0.8) })
    }, 70)
  } else if (!on && meterTimer !== null) {
    clearInterval(meterTimer)
    meterTimer = null
    useRec.setState({ micLevel: 0, deskLevel: 0 })
  }
}

/** Called when the Record workspace opens or closes. */
export function recorderVisible(on: boolean): void {
  wantSources = on
  if (on) void probe()
  void syncSources()
  meters(on || useRec.getState().phase !== 'idle')
}

export async function probe(force = false): Promise<void> {
  if (useRec.getState().probing) return
  useRec.setState({ probing: true })
  try {
    const p = (await window.api.rec.probe(force)) as RecProbe
    const st = useRec.getState()
    const patch: Partial<RecSettings> = {}
    if (!p.displays.some((d) => d.id === st.settings.displayId)) patch.displayId = (p.displays.find((d) => d.primary) || p.displays[0])?.id ?? null
    if (st.settings.areaDisplayId !== null && !p.displays.some((d) => d.id === st.settings.areaDisplayId)) {
      patch.area = null
      patch.areaDisplayId = null
      patch.target = 'screen'
    }
    if (st.settings.target === 'game' && p.ok && !p.gameMode) patch.target = 'screen'
    useRec.setState({ probe: p })
    if (Object.keys(patch).length) st.set(patch)
  } finally {
    useRec.setState({ probing: false })
  }
}

export async function chooseArea(): Promise<void> {
  const r = (await window.api.rec.selectArea()) as { displayId: number; rect: Area } | null
  if (!r) return
  const d = useRec.getState().probe?.displays.find((x) => x.id === r.displayId)
  const whole = d && r.rect.x <= 0 && r.rect.y <= 0 && r.rect.w >= d.bounds.width - 1 && r.rect.h >= d.bounds.height - 1
  if (whole) useRec.getState().set({ target: 'screen', displayId: r.displayId })
  else useRec.getState().set({ target: 'area', area: r.rect, areaDisplayId: r.displayId })
}

// ---------------------------------------------------------------- recording

interface AudioTake {
  startWall: number
  done: () => Promise<string | undefined>
}

interface Current {
  seg: number
  videoStart: number
  wallStart: number
  mic?: AudioTake
  desk?: AudioTake
}

interface DoneSegment {
  video: string
  wallDuration: number
  mic?: string
  micOffset?: number
  desk?: string
  deskOffset?: number
}

let cur: Current | null = null
let segments: DoneSegment[] = []
let busy = false
let restarts = 0

const MIME = ['audio/webm;codecs=pcm', 'audio/webm;codecs=opus', 'audio/webm'].find((m) => MediaRecorder.isTypeSupported(m)) || ''

function startAudio(src: Source, seg: number, kind: 'mic' | 'desk'): AudioTake {
  const rec = new MediaRecorder(src.dest.stream, MIME ? { mimeType: MIME, audioBitsPerSecond: 256000 } : undefined)
  let chain: Promise<void> = Promise.resolve()
  let path: string | undefined
  rec.ondataavailable = (e) => {
    if (!e.data.size) return
    const blob = e.data
    chain = chain.then(async () => {
      path = await window.api.rec.audioChunk(seg, kind, await blob.arrayBuffer())
    })
  }
  const stopped = new Promise<void>((res) => (rec.onstop = () => res()))
  rec.start(1000)
  const startWall = Date.now()
  return {
    startWall,
    done: async () => {
      if (rec.state !== 'inactive') rec.stop()
      await stopped
      await chain.catch(() => undefined)
      return path
    }
  }
}

async function startSegment(): Promise<void> {
  const r = (await window.api.rec.startVideo()) as { ok: boolean; error?: string; startWall?: number; segment: number }
  if (!r.ok) throw new Error(r.error || 'Screen capture failed to start')
  cur = {
    seg: r.segment,
    videoStart: r.startWall!,
    wallStart: Date.now(),
    mic: mic ? startAudio(mic, r.segment, 'mic') : undefined,
    desk: desk ? startAudio(desk, r.segment, 'desk') : undefined
  }
  const since = Date.now()
  useRec.setState({ phase: 'recording', since })
  void window.api.rec.barState({ state: 'rec', elapsed: useRec.getState().elapsed, since })
}

async function endSegment(videoPath?: string): Promise<void> {
  const c = cur
  if (!c) return
  cur = null
  const [v, micPath, deskPath] = await Promise.all([
    videoPath ? Promise.resolve({ path: videoPath }) : (window.api.rec.stopVideo() as Promise<{ path: string } | null>),
    c.mic?.done(),
    c.desk?.done()
  ])
  const wallDuration = (Date.now() - c.wallStart) / 1000
  const st = useRec.getState()
  useRec.setState({ elapsed: st.elapsed + (st.since ? (Date.now() - st.since) / 1000 : 0), since: 0 })
  if (!v) return
  segments.push({
    video: v.path,
    wallDuration,
    mic: micPath,
    micOffset: c.mic ? (c.mic.startWall - c.videoStart) / 1000 : undefined,
    desk: deskPath,
    deskOffset: c.desk ? (c.desk.startWall - c.videoStart) / 1000 : undefined
  })
}

function settingsForMain(): Record<string, unknown> | null {
  const { settings: s, probe: p } = useRec.getState()
  if (!p) return null
  if (s.target === 'game') {
    const displayId = s.displayId ?? p.displays.find((d) => d.primary)?.id ?? p.displays[0]?.id
    return { target: 'game', displayId, area: null, fps: s.fps, quality: s.quality, drawMouse: s.drawMouse, hideEditor: s.hideEditor, gameIndicator: s.gameIndicator }
  }
  const useArea = s.target === 'area' && s.area && p.displays.some((d) => d.id === s.areaDisplayId)
  const displayId = useArea ? s.areaDisplayId : (s.displayId ?? p.displays.find((d) => d.primary)?.id)
  if (displayId === null || displayId === undefined) return null
  return {
    target: useArea ? 'area' : 'screen',
    displayId,
    area: useArea ? s.area : null,
    fps: s.fps,
    quality: s.quality,
    drawMouse: s.drawMouse,
    hideEditor: s.hideEditor,
    gameIndicator: s.gameIndicator
  }
}

export async function startRecording(): Promise<void> {
  if (busy || useRec.getState().phase !== 'idle') return
  busy = true
  try {
    useRec.setState({ error: null, hint: null, phase: 'starting', elapsed: 0, since: 0, stats: null, game: null })
    if (!useRec.getState().probe) await probe()
    const p = useRec.getState().probe
    if (!p?.ok) throw new Error(p?.error || "Couldn't start screen capture")
    await syncSources()
    meters(true)
    const s = settingsForMain()
    if (!s) throw new Error('Pick a screen or an area to record first')
    segments = []
    restarts = 0
    const b = (await window.api.rec.begin(s)) as { ok: boolean; error?: string; code?: string; game?: RecState['game'] }
    if (!b.ok && b.code === 'needGame') {
      // Not a failure: the game has to be in front when recording starts.
      useRec.setState({ phase: 'idle', hint: b.error || 'Switch to your game, then press the record hotkey.' })
      meters(wantSources)
      void syncSources()
      return
    }
    if (!b.ok) throw new Error(b.error || "Couldn't start recording")
    useRec.setState({ game: b.game || null })
    try {
      await startSegment()
    } catch (e) {
      await window.api.rec.end()
      throw e
    }
  } catch (e) {
    useRec.setState({ phase: 'idle', error: (e as Error).message })
    meters(wantSources)
    void syncSources()
  } finally {
    busy = false
  }
}

export async function togglePause(): Promise<void> {
  if (busy) return
  const phase = useRec.getState().phase
  if (phase !== 'recording' && phase !== 'paused') return
  busy = true
  try {
    if (phase === 'recording') {
      await endSegment()
      useRec.setState({ phase: 'paused' })
      void window.api.rec.barState({ state: 'paused', elapsed: useRec.getState().elapsed })
    } else {
      await startSegment()
    }
  } catch (e) {
    useRec.setState({ error: (e as Error).message })
    busy = false
    await stopRecording()
  } finally {
    busy = false
  }
}

export async function stopRecording(): Promise<void> {
  if (busy) return
  const phase = useRec.getState().phase
  if (phase !== 'recording' && phase !== 'paused') return
  busy = true
  try {
    if (phase === 'recording') await endSegment()
    useRec.setState({ phase: 'saving' })
    await window.api.rec.end()
    const app = useStore.getState()
    app.setBusy('Saving your recording…')
    const res = (await window.api.rec.finish(segments)) as { ok: boolean; error?: string; video?: string; mic?: string; desk?: string }
    segments = []
    app.setBusy(null)
    if (!res.ok || !res.video) throw new Error(res.error || "Couldn't save the recording")
    useRec.setState({ last: { video: res.video, mic: res.mic, desk: res.desk } })
    if (useRec.getState().settings.addToTimeline) {
      const paths = [res.video, res.mic, res.desk].filter((x): x is string => !!x)
      const media = await app.importPaths(paths)
      const byPath = (p?: string): string | undefined => (p ? media.find((m) => m.path === p)?.id : undefined)
      const v = byPath(res.video)
      if (v) {
        useStore.getState().addRecording(v, byPath(res.mic), byPath(res.desk))
        useStore.getState().setWorkspace('video')
      }
    }
    useStore.getState().setToast('Recording saved in Videos › Easy Video Editor Recordings')
  } catch (e) {
    useStore.getState().setBusy(null)
    useRec.setState({ error: (e as Error).message })
  } finally {
    useRec.setState({ phase: 'idle', elapsed: 0, since: 0, stats: null, game: null })
    busy = false
    meters(wantSources)
    void syncSources()
  }
}

/** F12 / Shift+F12 (or the buttons on the floating REC panel). */
export function handleHotkey(what: 'toggle' | 'pause' | 'stop'): void {
  if (what !== 'toggle' && useRec.getState().phase === 'idle') return
  const phase = useRec.getState().phase
  if (what === 'pause') void togglePause()
  else if (what === 'stop') void stopRecording()
  else if (phase === 'idle') void startRecording()
  else void stopRecording()
}

/** Capture stopped by itself (screen mode change, security prompt...): save what we have and carry on. */
async function onVideoStopped(d: { error: string; path: string; segment: number; final?: boolean }): Promise<void> {
  if (!cur || cur.seg !== d.segment) return
  while (busy) await new Promise((r) => setTimeout(r, 50))
  if (!cur || cur.seg !== d.segment) return
  busy = true
  try {
    await endSegment(d.path)
    if (d.final) {
      // e.g. the game was closed: keep what was recorded and save it.
      busy = false
      useStore.getState().setToast(`${d.error} Your recording was saved.`)
      await stopRecording()
      return
    }
    restarts++
    if (restarts > 30) throw new Error(`Recording stopped: ${d.error}`)
    await new Promise((r) => setTimeout(r, 700))
    await startSegment()
  } catch (e) {
    useRec.setState({ error: (e as Error).message, phase: 'paused' })
    busy = false
    await stopRecording()
  } finally {
    busy = false
  }
}

/** "Test my PC": a short test recording of a busy moving picture, to check smoothness and file size. */
export async function runBenchmark(): Promise<void> {
  const st = useRec.getState()
  if (st.benchRunning || st.phase !== 'idle') return
  const p = st.probe
  const displayId = st.settings.displayId ?? p?.displays.find((d) => d.primary)?.id ?? p?.displays[0]?.id
  if (displayId === undefined || displayId === null) return
  useRec.setState({ benchRunning: true, error: null })
  try {
    const r = (await window.api.rec.benchmark({ displayId, fps: st.settings.fps, quality: st.settings.quality })) as BenchResult
    useRec.setState({ bench: r })
    void probe()
  } catch (e) {
    useRec.setState({ bench: { ok: false, error: (e as Error).message } })
  } finally {
    useRec.setState({ benchRunning: false })
  }
}

export function initRecorder(): void {
  window.api.rec.onHotkey(handleHotkey)
  window.api.rec.onVideoStopped((d) => void onVideoStopped(d))
  window.api.rec.onStats((s) => useRec.setState({ stats: s as RecStats }))
  window.api.rec.onNotice((m) => useStore.getState().setToast(m))
  void window.api.rec
    .lastBench()
    .then((b) => b && useRec.setState({ bench: b as BenchResult }))
    .catch(() => undefined)
  ;(window as unknown as Record<string, unknown>).__recHotkey = handleHotkey
}
