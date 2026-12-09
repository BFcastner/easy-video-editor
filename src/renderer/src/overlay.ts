// The small windows shown while recording: REC panel with timer, the area outline, and the
// "drag to choose an area" picker. Main process hides them from screen capture.
import './overlay.css'

interface OverlayApi {
  on: (channel: 'overlay:init' | 'overlay:state' | 'overlay:hotkeys', cb: (data: unknown) => void) => void
  action: (what: 'pause' | 'stop') => void
  selected: (rect: { x: number; y: number; w: number; h: number } | null) => void
}
const api = (window as unknown as { overlay: OverlayApi }).overlay
const mode = new URLSearchParams(location.search).get('mode') || 'bar'

const el = (tag: string, cls = '', html = ''): HTMLElement => {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (html) e.innerHTML = html
  return e
}

function fmt(s: number): string {
  const t = Math.max(0, Math.floor(s))
  const z = (n: number): string => String(n).padStart(2, '0')
  return `${z(Math.floor(t / 3600))}:${z(Math.floor((t % 3600) / 60))}:${z(t % 60)}`
}

if (mode === 'outline') {
  const o = el('div', 'outline')
  document.body.appendChild(o)
  api.on('overlay:init', (d) => o.classList.toggle('full', !!(d as { full: boolean }).full))
}

if (mode === 'bar') {
  const bar = el('div', 'bar starting')
  const dot = el('span', 'dot')
  const lbl = el('span', 'lbl', 'STARTING')
  const time = el('span', 'time', '00:00:00')
  const pause = el('button', 'pause', '&#10074;&#10074;') as HTMLButtonElement
  const stop = el('button', 'stop', '&#9632;') as HTMLButtonElement
  pause.title = 'Pause'
  stop.title = 'Stop recording'
  bar.append(dot, lbl, time, pause, stop)
  document.body.appendChild(bar)
  pause.onclick = () => api.action('pause')
  stop.onclick = () => api.action('stop')
  let st: { state: string; elapsed?: number; since?: number } = { state: 'starting' }
  const tick = (): void => {
    let s = st.elapsed || 0
    if (st.state === 'rec' && st.since) s += (Date.now() - st.since) / 1000
    time.textContent = fmt(s)
  }
  setInterval(tick, 200)
  api.on('overlay:state', (d) => {
    st = d as typeof st
    bar.className = `bar ${st.state === 'rec' ? '' : st.state}`
    lbl.textContent = st.state === 'rec' ? 'REC' : st.state === 'paused' ? 'PAUSED' : st.state === 'saving' ? 'SAVING' : 'STARTING'
    pause.innerHTML = st.state === 'paused' ? '&#9654;' : '&#10074;&#10074;'
    pause.title = st.state === 'paused' ? 'Resume' : 'Pause'
    tick()
  })
  api.on('overlay:hotkeys', (d) => {
    const h = d as { toggle: string; pause: string }
    if (h.pause) pause.title += ` (${h.pause})`
    if (h.toggle) stop.title += ` (${h.toggle})`
  })
}

if (mode === 'select') {
  const root = el('div', 'picker')
  const shade = el('div', 'shade')
  const tip = el('div', 'tip')
  tip.innerHTML = 'Drag to choose the area to record <span class="kbd">Enter</span> to confirm <span class="kbd">Esc</span> to cancel'
  const whole = el('button', '', 'Whole screen')
  tip.appendChild(whole)
  root.append(shade, tip)
  document.body.appendChild(root)
  let W = window.innerWidth
  let H = window.innerHeight
  api.on('overlay:init', (d) => {
    const i = d as { width: number; height: number }
    W = i.width
    H = i.height
  })
  let rect: { x: number; y: number; w: number; h: number } | null = null
  let sel: HTMLElement | null = null
  let tools: HTMLElement | null = null
  const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2)

  const confirm = (): void => {
    if (rect && rect.w >= 32 && rect.h >= 32) api.selected({ x: rect.x, y: rect.y, w: even(rect.w), h: even(rect.h) })
  }
  whole.onclick = (e) => {
    e.stopPropagation()
    api.selected({ x: 0, y: 0, w: W, h: H })
  }

  const render = (): void => {
    if (!rect) return
    if (!sel) {
      shade.remove()
      sel = el('div', 'sel')
      for (const h of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
        const hd = el('div', `h ${h}`)
        hd.dataset.h = h
        sel.appendChild(hd)
      }
      tools = el('div', 'tools')
      root.append(sel, tools)
    }
    Object.assign(sel.style, { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.w}px`, height: `${rect.h}px` })
    const dpr = window.devicePixelRatio || 1
    tools!.innerHTML = ''
    const size = el('span', 'size', `${even(rect.w * dpr)} × ${even(rect.h * dpr)}`)
    const ok = el('button', 'primary', '✓ Record this area')
    const cancel = el('button', '', 'Cancel')
    ok.onmousedown = (e) => e.stopPropagation()
    cancel.onmousedown = (e) => e.stopPropagation()
    ok.onclick = confirm
    cancel.onclick = () => api.selected(null)
    tools!.append(size, ok, cancel)
    const below = rect.y + rect.h + 44 < H
    Object.assign(tools!.style, {
      left: `${Math.max(6, Math.min(rect.x, W - 330))}px`,
      top: `${below ? rect.y + rect.h + 10 : Math.max(6, rect.y - 40)}px`
    })
    if (!below && rect.y < 50) tools!.style.top = `${rect.y + 10}px`
  }

  let drag: { kind: string; x0: number; y0: number; r0: { x: number; y: number; w: number; h: number } } | null = null
  root.addEventListener('mousedown', (e) => {
    if ((e.target as HTMLElement).closest('.tip, .tools')) return
    const t = e.target as HTMLElement
    const r0 = rect ? { ...rect } : { x: e.clientX, y: e.clientY, w: 0, h: 0 }
    if (t.dataset.h) drag = { kind: t.dataset.h, x0: e.clientX, y0: e.clientY, r0 }
    else if (t === sel) drag = { kind: 'move', x0: e.clientX, y0: e.clientY, r0 }
    else drag = { kind: 'new', x0: e.clientX, y0: e.clientY, r0: { x: e.clientX, y: e.clientY, w: 0, h: 0 } }
  })
  window.addEventListener('mousemove', (e) => {
    if (!drag) return
    const dx = e.clientX - drag.x0
    const dy = e.clientY - drag.y0
    const r = { ...drag.r0 }
    if (drag.kind === 'new') {
      r.x = Math.min(drag.x0, e.clientX)
      r.y = Math.min(drag.y0, e.clientY)
      r.w = Math.abs(dx)
      r.h = Math.abs(dy)
    } else if (drag.kind === 'move') {
      r.x = Math.max(0, Math.min(W - r.w, r.x + dx))
      r.y = Math.max(0, Math.min(H - r.h, r.y + dy))
    } else {
      if (drag.kind.includes('w')) {
        r.x = Math.min(drag.r0.x + drag.r0.w - 32, drag.r0.x + dx)
        r.w = drag.r0.w + (drag.r0.x - r.x)
      }
      if (drag.kind.includes('e')) r.w = Math.max(32, drag.r0.w + dx)
      if (drag.kind.includes('n')) {
        r.y = Math.min(drag.r0.y + drag.r0.h - 32, drag.r0.y + dy)
        r.h = drag.r0.h + (drag.r0.y - r.y)
      }
      if (drag.kind.includes('s')) r.h = Math.max(32, drag.r0.h + dy)
    }
    r.x = Math.max(0, r.x)
    r.y = Math.max(0, r.y)
    r.w = Math.min(r.w, W - r.x)
    r.h = Math.min(r.h, H - r.y)
    if (drag.kind !== 'new' || r.w > 3 || r.h > 3) {
      rect = r
      render()
    }
  })
  window.addEventListener('mouseup', () => {
    if (drag && rect && (rect.w < 32 || rect.h < 32)) {
      rect.w = Math.max(rect.w, 32)
      rect.h = Math.max(rect.h, 32)
      render()
    }
    drag = null
  })
  root.addEventListener('dblclick', (e) => {
    if ((e.target as HTMLElement).closest('.tip, .tools')) return
    confirm()
  })
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') api.selected(null)
    if (e.key === 'Enter') confirm()
  })
}
