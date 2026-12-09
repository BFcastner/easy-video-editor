import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useStore, useTime, projectDuration } from '../store'
import { engine, PREVIEW_SHORT } from '../engine/preview'
import { clipEnd, contentRect, frameSize, type Clip } from '@shared/types'
import { drawText } from '../engine/text'
import { fmtTime } from '../util'

export function Viewer(): React.JSX.Element {
  const format = useStore((s) => s.project.format)
  const hasClips = useStore((s) => s.project.clips.length > 0)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState({ w: 640, h: 360 })
  const { w: CW, h: CH } = frameSize(format, PREVIEW_SHORT)

  useEffect(() => {
    engine.attach(canvasRef.current)
    return () => engine.attach(null)
  }, [format])

  useLayoutEffect(() => {
    const el = stageRef.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      const aw = el.clientWidth - 24
      const ah = el.clientHeight - 24
      const s = Math.min(aw / CW, ah / CH)
      setBox({ w: Math.max(50, CW * s), h: Math.max(50, CH * s) })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [CW, CH])

  return (
    <div className="viewer">
      <div className="stage" ref={stageRef}>
        <div className="stage-inner" style={{ width: box.w, height: box.h }}>
          <canvas ref={canvasRef} width={CW} height={CH} />
          <Handles w={box.w} h={box.h} />
          {!hasClips && (
            <div className="empty-viewer" style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column' }}>
              <b>Start by importing your clips</b>
              <span>Drag files onto the window, or press Ctrl+I.</span>
              <span>Then drag them down onto the timeline.</span>
            </div>
          )}
        </div>
      </div>
      <Transport />
    </div>
  )
}

function Transport(): React.JSX.Element {
  const t = useTime((s) => s.t)
  const playing = useTime((s) => s.playing)
  const rate = useTime((s) => s.rate)
  const dur = useStore((s) => projectDuration(s.project))
  return (
    <div className="transport">
      <button className="icon ghost" title="Go to start (Home)" onClick={() => engine.seek(0)}>
        ⏮
      </button>
      <button className="icon ghost" title="Back one frame (←)" onClick={() => engine.seek(t - 1 / 30)}>
        ◂
      </button>
      <button className="icon" style={{ minWidth: 44 }} title="Play / pause (Space)" onClick={() => engine.toggle()}>
        {playing ? '❚❚' : '▶'}
      </button>
      <button className="icon ghost" title="Forward one frame (→)" onClick={() => engine.seek(t + 1 / 30)}>
        ▸
      </button>
      <button className="icon ghost" title="Go to end (End)" onClick={() => engine.seek(dur)}>
        ⏭
      </button>
      <span className="spacer" />
      <span className="timecode">
        {fmtTime(t)} <span className="d">/ {fmtTime(dur)}</span>
      </span>
      <span className="spacer" />
      <span className="hint" style={{ minWidth: 60, textAlign: 'right' }}>
        {playing && rate !== 1 ? `${rate > 0 ? '▶' : '◀'} ${Math.abs(rate)}×` : ''}
      </span>
    </div>
  )
}

/** Draggable on-screen boxes for moving and resizing overlays, text, blur boxes and the zoom focus. */
function Handles({ w, h }: { w: number; h: number }): React.JSX.Element | null {
  const selection = useStore((s) => s.selection)
  const project = useStore((s) => s.project)
  const workspace = useStore((s) => s.workspace)
  const t = useTime((s) => s.t)
  const sel = project.clips.filter((c) => selection.includes(c.id) && c.type !== 'audio')
  if (sel.length !== 1) return null
  const c = sel[0]
  if (t < c.start - 0.001 || t > clipEnd(c) + 0.001) return null
  const st = useStore.getState()

  const drag = (e: React.MouseEvent, apply: (c: Clip, dx: number, dy: number) => void): void => {
    e.preventDefault()
    e.stopPropagation()
    const x0 = e.clientX
    const y0 = e.clientY
    st.beginGesture()
    let dx = 0
    let dy = 0
    const move = (ev: MouseEvent): void => {
      dx = (ev.clientX - x0) / w
      dy = (ev.clientY - y0) / h
      st.updateGesture((p) => {
        const cc = p.clips.find((x) => x.id === c.id)
        if (cc) apply(cc, dx, dy)
      })
    }
    const up = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      st.endGesture((p) => {
        const cc = p.clips.find((x) => x.id === c.id)
        if (cc) apply(cc, dx, dy)
      })
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }
  const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v))

  if (workspace === 'effects' && c.effects && (c.effects.zoom !== 1 || c.effects.zoomAnimate)) {
    const base = c.effects
    return (
      <div
        className="zoom-target"
        title="Drag to choose where the zoom focuses"
        style={{ left: base.zoomX * w, top: base.zoomY * h }}
        onMouseDown={(e) =>
          drag(e, (cc, dx, dy) => {
            cc.effects!.zoomX = clamp(base.zoomX + dx, 0, 1)
            cc.effects!.zoomY = clamp(base.zoomY + dy, 0, 1)
          })
        }
      />
    )
  }
  if (workspace !== 'video') return null

  if (c.type === 'text' && c.text) {
    const tp = c.text
    const { w: FW, h: FH } = frameSize(project.format, PREVIEW_SHORT)
    const bb = drawText(measureCtx(), tp, FW, FH, 0)
    return (
      <div
        className="overlay-box"
        style={{ left: bb.x * w, top: bb.y * h, width: bb.w * w, height: bb.h * h }}
        onMouseDown={(e) =>
          drag(e, (cc, dx, dy) => {
            cc.text!.x = clamp(tp.x + dx, 0, 1)
            cc.text!.y = clamp(tp.y + dy, 0, 1)
          })
        }
      >
        <div
          className="h"
          onMouseDown={(e) =>
            drag(e, (cc, _dx, dy) => {
              cc.text!.size = clamp(tp.size * (1 + (dy * h) / Math.max(20, bb.h * h)), 0.015, 0.4)
            })
          }
        />
      </div>
    )
  }
  if (c.type === 'blur' && c.blurBox) {
    const b = c.blurBox
    return (
      <div
        className="overlay-box"
        style={{ left: (b.x - b.w / 2) * w, top: (b.y - b.h / 2) * h, width: b.w * w, height: b.h * h }}
        onMouseDown={(e) =>
          drag(e, (cc, dx, dy) => {
            cc.blurBox!.x = clamp(b.x + dx, 0, 1)
            cc.blurBox!.y = clamp(b.y + dy, 0, 1)
          })
        }
      >
        <div
          className="h"
          onMouseDown={(e) =>
            drag(e, (cc, dx, dy) => {
              const nw = clamp(b.w + dx, 0.02, 1)
              const nh = clamp(b.h + dy, 0.02, 1)
              cc.blurBox!.w = nw
              cc.blurBox!.h = nh
              cc.blurBox!.x = b.x - b.w / 2 + nw / 2
              cc.blurBox!.y = b.y - b.h / 2 + nh / 2
            })
          }
        />
      </div>
    )
  }
  if ((c.type === 'video' || c.type === 'image') && c.visual) {
    const m = project.media.find((x) => x.id === c.mediaId)
    if (!m) return null
    const vis = c.visual
    const r = contentRect(vis.fit, m.width, m.height, w, h, vis)
    return (
      <div
        className="overlay-box"
        title="Drag to move. Drag the corner to resize."
        style={{ left: r.x, top: r.y, width: r.w, height: r.h, borderStyle: vis.scale === 1 && vis.x === 0.5 && vis.y === 0.5 ? 'dashed' : 'solid' }}
        onMouseDown={(e) =>
          drag(e, (cc, dx, dy) => {
            cc.visual!.x = clamp(vis.x + dx, -0.5, 1.5)
            cc.visual!.y = clamp(vis.y + dy, -0.5, 1.5)
          })
        }
      >
        <div
          className="h"
          onMouseDown={(e) =>
            drag(e, (cc, dx, dy) => {
              const grow = Math.max(dx * w / r.w, dy * h / r.h)
              const ns = clamp(vis.scale * (1 + grow), 0.05, 4)
              cc.visual!.scale = ns
              // keep the top-left corner in place
              const left = vis.x - (r.w / w) / 2
              const top = vis.y - (r.h / h) / 2
              cc.visual!.x = left + ((r.w / w) * ns) / vis.scale / 2
              cc.visual!.y = top + ((r.h / h) * ns) / vis.scale / 2
            })
          }
        />
      </div>
    )
  }
  return null
}

let _measure: CanvasRenderingContext2D | null = null
function measureCtx(): CanvasRenderingContext2D {
  if (!_measure) _measure = document.createElement('canvas').getContext('2d')!
  return _measure
}
