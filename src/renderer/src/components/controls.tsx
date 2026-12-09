import { useRef } from 'react'
import { useStore } from '../store'
import type { Clip, Project } from '@shared/types'

/**
 * Edits clips live while a control is being dragged, and records a single undo step at the end.
 */
export function useLiveEdit(ids: string[]): {
  live: (fn: (c: Clip, p: Project) => void) => void
  end: () => void
  once: (fn: (c: Clip, p: Project) => void) => void
} {
  const last = useRef<((c: Clip, p: Project) => void) | null>(null)
  const applyTo = (p: Project, fn: (c: Clip, p: Project) => void): void => {
    for (const c of p.clips) if (ids.includes(c.id)) fn(c, p)
  }
  return {
    live: (fn) => {
      const st = useStore.getState()
      if (!st.gesture) st.beginGesture()
      last.current = fn
      st.updateGesture((p) => applyTo(p, fn))
    },
    end: () => {
      const st = useStore.getState()
      if (!st.gesture) return
      const fn = last.current
      st.endGesture((p) => fn && applyTo(p, fn))
      last.current = null
    },
    once: (fn) => useStore.getState().updateClips(ids, fn)
  }
}

interface SliderProps {
  label: string
  value: number
  min: number
  max: number
  step?: number
  display?: (v: number) => string
  ids: string[]
  apply: (c: Clip, v: number) => void
  hint?: string
}

export function Slider({ label, value, min, max, step = 1, display, ids, apply, hint }: SliderProps): React.JSX.Element {
  const ed = useLiveEdit(ids)
  return (
    <div className="field" title={hint}>
      <label>
        <span>{label}</span>
        <span>{display ? display(value) : value}</span>
      </label>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => {
          const v = Number(e.target.value)
          ed.live((c) => apply(c, v))
        }}
        onPointerUp={() => ed.end()}
        onKeyUp={() => ed.end()}
        onBlur={() => ed.end()}
        onDoubleClick={() => undefined}
      />
    </div>
  )
}

export function Toggle({ label, checked, onChange, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; hint?: string }): React.JSX.Element {
  return (
    <label className="field-row" style={{ marginBottom: 10, cursor: 'pointer' }} title={hint}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  )
}

export function Seg<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }): React.JSX.Element {
  return (
    <div className="seg" style={{ marginBottom: 12 }}>
      {options.map(([v, l]) => (
        <button key={v} className={value === v ? 'active' : ''} style={{ flex: 1 }} onClick={() => onChange(v)}>
          {l}
        </button>
      ))}
    </div>
  )
}

export const pct = (v: number): string => `${Math.round(v * 100)}%`
export const secs = (v: number): string => `${v.toFixed(1)}s`
