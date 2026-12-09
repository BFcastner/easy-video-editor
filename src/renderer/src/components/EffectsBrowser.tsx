import { useStore, useTime } from '../store'
import { setReverse, setSpeed } from '../projectIO'
import { defaultEffects, type Clip, type Effects } from '@shared/types'

interface Fx {
  icon: string
  name: string
  desc: string
  apply: (c: Clip) => void
  visualOnly?: boolean
  speed?: number
  reverse?: boolean
}

const fx = (patch: Partial<Effects>) => (c: Clip): void => {
  if (c.effects) Object.assign(c.effects, patch)
}

const GROUPS: { title: string; items: Fx[] }[] = [
  {
    title: 'Speed & reverse',
    items: [
      { icon: '🐢', name: 'Slow motion', desc: 'Half speed (video and its sound)', apply: () => undefined, speed: 0.5 },
      { icon: '🐌', name: 'Super slow', desc: 'Quarter speed', apply: () => undefined, speed: 0.25 },
      { icon: '⏩', name: 'Fast forward', desc: 'Double speed', apply: () => undefined, speed: 2 },
      { icon: '⏭', name: 'Very fast', desc: '4× speed, great for skipping boring parts', apply: () => undefined, speed: 4 },
      { icon: '▶', name: 'Normal speed', desc: 'Back to 1×', apply: () => undefined, speed: 1 },
      { icon: '◀◀', name: 'Reverse', desc: 'Play backwards (turn off by clicking again)', apply: () => undefined, reverse: true }
    ]
  },
  {
    title: 'Transitions',
    items: [
      { icon: '◐', name: 'Crossfade', desc: 'Blend smoothly from the previous clip', apply: (c) => (c.transIn = { type: c.type === 'text' || c.type === 'blur' ? 'fade' : 'cross', duration: 0.5 }) },
      { icon: '◒', name: 'Fade from black', desc: 'Clip fades in at the start', apply: (c) => (c.transIn = { type: 'fade', duration: 0.6 }) },
      { icon: '◓', name: 'Fade to black', desc: 'Clip fades out at the end', apply: (c) => (c.transOut = { type: 'fade', duration: 0.8 }) },
      { icon: '▮', name: 'Hard cut', desc: 'Remove transitions', apply: (c) => ((c.transIn = { type: 'none', duration: 0.5 }), (c.transOut = { type: 'none', duration: 0.5 })) }
    ]
  },
  {
    title: 'Zoom & motion',
    items: [
      { icon: '🔍', name: 'Punch-in', desc: 'Quick zoom for emphasis (great for reactions)', apply: fx({ zoom: 1.35, zoomAnimate: false }), visualOnly: true },
      { icon: '🔎', name: 'Big punch-in', desc: 'Dramatic close-up', apply: fx({ zoom: 1.8, zoomAnimate: false }), visualOnly: true },
      { icon: '↗', name: 'Slow zoom in', desc: 'Gentle zoom over the clip (Ken Burns)', apply: fx({ zoom: 1, zoomEnd: 1.2, zoomAnimate: true }), visualOnly: true },
      { icon: '↙', name: 'Slow zoom out', desc: 'Start close, pull back', apply: fx({ zoom: 1.25, zoomEnd: 1, zoomAnimate: true }), visualOnly: true },
      { icon: '〰', name: 'Shake', desc: 'Camera shake for impact moments', apply: fx({ shake: 45 }), visualOnly: true }
    ]
  },
  {
    title: 'Color looks',
    items: [
      { icon: '✨', name: 'Vivid', desc: 'Richer colors', apply: fx({ saturation: 135, contrast: 110 }), visualOnly: true },
      { icon: '☀', name: 'Brighten', desc: 'Fix dark footage', apply: fx({ brightness: 18, contrast: 105 }), visualOnly: true },
      { icon: '🎞', name: 'Cinematic', desc: 'Punchy contrast, softer colors', apply: fx({ contrast: 125, saturation: 85, brightness: -5 }), visualOnly: true },
      { icon: '🌫', name: 'Faded', desc: 'Washed-out, nostalgic', apply: fx({ contrast: 80, saturation: 70, brightness: 8 }), visualOnly: true },
      { icon: '⚫', name: 'Black & white', desc: 'Classic mono look', apply: fx({ grayscale: true }), visualOnly: true }
    ]
  },
  {
    title: 'Blur',
    items: [
      { icon: '💧', name: 'Blur clip', desc: 'Blur the whole clip (e.g. behind text)', apply: fx({ blur: 14 }), visualOnly: true },
      { icon: '↺', name: 'Reset effects', desc: 'Back to the original look', apply: (c) => c.effects && (c.effects = defaultEffects()), visualOnly: true }
    ]
  }
]

export function EffectsBrowser(): React.JSX.Element {
  const selection = useStore((s) => s.selection)
  const project = useStore((s) => s.project)
  const sel = project.clips.filter((c) => selection.includes(c.id) && c.type !== 'audio')

  const apply = (f: Fx): void => {
    const st = useStore.getState()
    if (f.speed !== undefined || f.reverse) {
      // speed and reverse also apply to the selected (linked) sound
      const ids = st.project.clips.filter((c) => st.selection.includes(c.id)).map((c) => c.id)
      if (f.speed !== undefined) setSpeed(ids, f.speed)
      else {
        const timed = st.project.clips.filter((c) => ids.includes(c.id) && (c.type === 'video' || c.type === 'audio'))
        void setReverse(ids, !timed.every((c) => c.reverse))
      }
      return
    }
    const targets = sel.filter((c) => !f.visualOnly || c.effects)
    if (!targets.length) {
      st.setToast(f.visualOnly ? 'Select a video clip or picture on the timeline first' : 'Select a clip on the timeline first')
      return
    }
    st.updateClips(
      targets.map((c) => c.id),
      (c) => f.apply(c)
    )
    st.setToast(`${f.name} applied to ${targets.length} clip${targets.length > 1 ? 's' : ''}`)
  }

  return (
    <>
      <div className="panel-head">Effects</div>
      <div className="panel-body">
        <p className="hint" style={{ marginTop: 0 }}>
          {sel.length ? `Click an effect to apply it to the ${sel.length} selected clip${sel.length > 1 ? 's' : ''}.` : 'Select one or more clips on the timeline, then click an effect.'}
        </p>
        {GROUPS.map((g) => (
          <div key={g.title}>
            <h4 style={{ margin: '6px 0 8px', fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.6, color: 'var(--muted)' }}>{g.title}</h4>
            <div className="fx-grid">
              {g.items.map((f) => (
                <button key={f.name} className="fx-card" onClick={() => apply(f)} title={f.desc}>
                  <span className="ic">{f.icon}</span>
                  <span className="nm">{f.name}</span>
                  <span className="ds">{f.desc}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
        <h4 style={{ margin: '6px 0 8px', fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.6, color: 'var(--muted)' }}>Hide something</h4>
        <div className="fx-grid">
          <button className="fx-card" onClick={() => useStore.getState().addBlurBox(useTime.getState().t)}>
            <span className="ic">▦</span>
            <span className="nm">Blur box</span>
            <span className="ds">Blur just one area, like a name or a face</span>
          </button>
        </div>
      </div>
    </>
  )
}
