// The small windows used while recording: REC panel with timer, area outline, "drag to choose an
// area" picker, the drawing layer and its toolbar, a keep-alive pixel and the speed-test pattern.
// Main process decides which ones are hidden from screen capture.
import './overlay.css'

type Channel = 'overlay:init' | 'overlay:state' | 'overlay:hotkeys' | 'overlay:stats' | 'overlay:draw' | 'overlay:drawCmd'
interface OverlayApi {
  on: (channel: Channel, cb: (data: unknown) => void) => void
  action: (what: 'pause' | 'stop' | 'draw') => void
  selected: (rect: { x: number; y: number; w: number; h: number } | null) => void
  drawSet: (patch: Record<string, unknown>) => void
  benchFps: (fps: number) => void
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

// ---------------------------------------------------------------- area outline
if (mode === 'outline') {
  const o = el('div', 'outline')
  document.body.appendChild(o)
  api.on('overlay:init', (d) => o.classList.toggle('full', !!(d as { full: boolean }).full))
}

// ---------------------------------------------------------------- REC panel
if (mode === 'bar') {
  const bar = el('div', 'bar starting')
  const dot = el('span', 'dot')
  const lbl = el('span', 'lbl', 'STARTING')
  const time = el('span', 'time', '00:00:00')
  const health = el('span', 'health ok')
  health.title = 'Recording smoothly'
  const draw = el('button', 'drawbtn', '&#9998;') as HTMLButtonElement
  const pause = el('button', 'pause', '&#10074;&#10074;') as HTMLButtonElement
  const stop = el('button', 'stop', '&#9632;') as HTMLButtonElement
  draw.title = 'Draw on screen'
  pause.title = 'Pause'
  stop.title = 'Stop recording'
  bar.append(dot, lbl, time, health, draw, pause, stop)
  document.body.appendChild(bar)
  draw.onclick = () => api.action('draw')
  pause.onclick = () => api.action('pause')
  stop.onclick = () => api.action('stop')
  let st: { state: string; elapsed?: number; since?: number } = { state: 'starting' }
  const tick = (): void => {
    let s = st.elapsed || 0
    if (st.state === 'rec' && st.since) s += (Date.now() - st.since) / 1000
    time.textContent = fmt(s)
  }
  setInterval(tick, 200)
  api.on('overlay:init', (d) => {
    if ((d as { mini?: boolean }).mini) bar.classList.add('mini')
  })
  api.on('overlay:state', (d) => {
    st = d as typeof st
    const mini = bar.classList.contains('mini')
    bar.className = `bar ${st.state === 'rec' ? '' : st.state} ${mini ? 'mini' : ''}`
    lbl.textContent = st.state === 'rec' ? 'REC' : st.state === 'paused' ? 'PAUSED' : st.state === 'saving' ? 'SAVING' : 'STARTING'
    pause.innerHTML = st.state === 'paused' ? '&#9654;' : '&#10074;&#10074;'
    pause.title = pause.title.replace(/^(Pause|Resume)/, st.state === 'paused' ? 'Resume' : 'Pause')
    tick()
  })
  api.on('overlay:hotkeys', (d) => {
    const h = d as { toggle: string; pause: string; draw: string; drawAvailable: boolean }
    if (h.pause) pause.title += ` (${h.pause})`
    if (h.toggle) stop.title += ` (${h.toggle})`
    if (h.draw) draw.title += ` (${h.draw})`
    if (!h.drawAvailable) draw.style.display = 'none'
  })
  api.on('overlay:stats', (d) => {
    const s = d as { busy: boolean; disk: string; freeBytes: number | null }
    health.className = `health ${s.disk !== 'ok' ? 'disk' : s.busy ? 'busy' : 'ok'}`
    health.title =
      s.disk !== 'ok'
        ? `Disk almost full (${s.freeBytes ? Math.round(s.freeBytes / 1024 ** 3) : 0} GB left)`
        : s.busy
          ? 'Your PC is struggling to keep up. Try 30 fps or a lower quality.'
          : 'Recording smoothly'
  })
}

// ---------------------------------------------------------------- keep-alive pixel
if (mode === 'keepalive') {
  // Changes every frame so Windows keeps delivering frames even when nothing else moves.
  const c = el('canvas') as HTMLCanvasElement
  c.width = 2
  c.height = 2
  c.className = 'keepalive'
  document.body.appendChild(c)
  const g = c.getContext('2d')!
  let n = 0
  const loop = (): void => {
    g.fillStyle = n++ % 2 ? '#000000' : '#030303'
    g.fillRect(0, 0, 2, 2)
    requestAnimationFrame(loop)
  }
  loop()
}

// ---------------------------------------------------------------- speed-test pattern
if (mode === 'bench') {
  // A busy, always-changing full-screen picture (like a fast game) drawn by the graphics card.
  const c = el('canvas') as HTMLCanvasElement
  c.className = 'bench'
  const msg = el('div', 'benchmsg', 'Testing how smoothly your PC records…<br><small>This takes about 6 seconds.</small>')
  document.body.append(c, msg)
  const dpr = window.devicePixelRatio || 1
  c.width = Math.round(innerWidth * dpr)
  c.height = Math.round(innerHeight * dpr)
  const gl = c.getContext('webgl')
  let frames = 0
  let last = performance.now()
  if (gl) {
    const vs = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}'
    const fs = `precision mediump float;uniform float t;uniform vec2 r;
      float h(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233))+t)*43758.5453);}
      void main(){vec2 uv=gl_FragCoord.xy/r;
        vec3 col=0.5+0.5*cos(t*1.7+uv.xyx*6.+vec3(0,2,4));
        float n=h(floor(gl_FragCoord.xy/3.)+floor(t*60.));
        float bars=step(0.5,fract(uv.x*12.+t*1.3));
        gl_FragColor=vec4(mix(col,vec3(n),0.35)*mix(0.75,1.,bars),1.);}`
    const sh = (type: number, src: string): WebGLShader => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, src)
      gl.compileShader(s)
      return s
    }
    const prog = gl.createProgram()!
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, vs))
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fs))
    gl.linkProgram(prog)
    gl.useProgram(prog)
    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    const loc = gl.getAttribLocation(prog, 'p')
    gl.enableVertexAttribArray(loc)
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)
    const ut = gl.getUniformLocation(prog, 't')
    const ur = gl.getUniformLocation(prog, 'r')
    gl.viewport(0, 0, c.width, c.height)
    const loop = (now: number): void => {
      gl.uniform1f(ut, now / 1000)
      gl.uniform2f(ur, c.width, c.height)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      frames++
      if (now - last >= 1000) {
        api.benchFps((frames * 1000) / (now - last))
        frames = 0
        last = now
      }
      requestAnimationFrame(loop)
    }
    requestAnimationFrame(loop)
  }
}

// ---------------------------------------------------------------- area picker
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

// ---------------------------------------------------------------- drawing
type Tool = 'pen' | 'highlighter' | 'arrow' | 'rect' | 'ellipse' | 'eraser'
interface DrawState {
  tool: Tool
  color: string
  size: 1 | 2 | 3
  board: 'none' | 'white' | 'black'
  active: boolean
}
const COLORS = ['#ff3b30', '#ffcc00', '#34c759', '#0a84ff', '#ffffff', '#111111']
const HL_COLORS: Record<string, string> = { '#111111': '#ffe600' } // a black highlighter makes no sense

/** Keyboard shortcuts shared by the drawing layer and its toolbar. */
function drawKeys(e: KeyboardEvent, st: DrawState): Record<string, unknown> | null {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') return { cmd: 'undo' }
  if (e.ctrlKey || e.metaKey || e.altKey) return null
  const k = e.key.toLowerCase()
  const tools: Record<string, Tool> = { p: 'pen', h: 'highlighter', a: 'arrow', r: 'rect', o: 'ellipse', e: 'eraser' }
  if (tools[k]) return { tool: tools[k] }
  if (k >= '1' && k <= '6') return { color: COLORS[Number(k) - 1] }
  if (k === 'w') return { board: st.board === 'white' ? 'none' : 'white' }
  if (k === 'b') return { board: st.board === 'black' ? 'none' : 'black' }
  if (k === '[') return { size: Math.max(1, st.size - 1) }
  if (k === ']') return { size: Math.min(3, st.size + 1) }
  if (e.key === 'Delete' || e.key === 'Backspace') return { cmd: 'clear' }
  if (e.key === 'Escape') return { cmd: 'done' }
  return null
}

if (mode === 'draw') {
  interface Shape {
    tool: Exclude<Tool, 'eraser'>
    color: string
    width: number
    pts: number[] // x0,y0,x1,y1,... (screen-independent pixels)
  }
  const c = el('canvas', 'drawcanvas') as HTMLCanvasElement
  const ring = el('div', 'eraser-ring')
  document.body.append(c, ring)
  const g = c.getContext('2d')!
  let st: DrawState = { tool: 'pen', color: COLORS[0], size: 2, board: 'none', active: false }
  const shapes: Shape[] = []
  const history: Shape[][] = []
  let live: Shape | null = null
  let erasing = false

  const resize = (): void => {
    const dpr = window.devicePixelRatio || 1
    c.width = Math.round(innerWidth * dpr)
    c.height = Math.round(innerHeight * dpr)
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    render()
  }
  const widthFor = (tool: Tool, size: number): number =>
    tool === 'highlighter' ? [14, 24, 40][size - 1] : [3, 6, 11][size - 1]

  function drawShape(s: Shape): void {
    const p = s.pts
    if (p.length < 2) return
    g.save()
    g.lineCap = 'round'
    g.lineJoin = 'round'
    g.strokeStyle = s.color
    g.fillStyle = s.color
    g.lineWidth = s.width
    if (s.tool === 'highlighter') g.globalAlpha = 0.38
    const x0 = p[0]
    const y0 = p[1]
    const x1 = p[p.length - 2]
    const y1 = p[p.length - 1]
    g.beginPath()
    if (s.tool === 'pen' || s.tool === 'highlighter') {
      if (p.length === 2) {
        g.arc(x0, y0, s.width / 2, 0, Math.PI * 2)
        g.globalAlpha = s.tool === 'highlighter' ? 0.38 : 1
        g.fill()
        g.restore()
        return
      }
      g.moveTo(x0, y0)
      // smooth the line through the midpoints of the points
      for (let i = 2; i < p.length - 2; i += 2) {
        const mx = (p[i] + p[i + 2]) / 2
        const my = (p[i + 1] + p[i + 3]) / 2
        g.quadraticCurveTo(p[i], p[i + 1], mx, my)
      }
      g.lineTo(x1, y1)
      g.stroke()
    } else if (s.tool === 'arrow') {
      const ang = Math.atan2(y1 - y0, x1 - x0)
      const head = Math.min(Math.hypot(x1 - x0, y1 - y0) * 0.5, s.width * 3.5 + 12)
      const bx = x1 - Math.cos(ang) * head * 0.8
      const by = y1 - Math.sin(ang) * head * 0.8
      g.moveTo(x0, y0)
      g.lineTo(bx, by)
      g.stroke()
      g.beginPath()
      g.moveTo(x1, y1)
      g.lineTo(x1 - Math.cos(ang - 0.45) * head, y1 - Math.sin(ang - 0.45) * head)
      g.lineTo(x1 - Math.cos(ang + 0.45) * head, y1 - Math.sin(ang + 0.45) * head)
      g.closePath()
      g.fill()
    } else if (s.tool === 'rect') {
      g.strokeRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0))
    } else if (s.tool === 'ellipse') {
      g.ellipse((x0 + x1) / 2, (y0 + y1) / 2, Math.abs(x1 - x0) / 2, Math.abs(y1 - y0) / 2, 0, 0, Math.PI * 2)
      g.stroke()
    }
    g.restore()
  }

  function render(): void {
    g.clearRect(0, 0, innerWidth, innerHeight)
    if (st.board !== 'none') {
      g.fillStyle = st.board === 'white' ? '#ffffff' : '#16181d'
      g.fillRect(0, 0, innerWidth, innerHeight)
    }
    for (const s of shapes) drawShape(s)
    if (live) drawShape(live)
  }

  const snapshot = (): void => {
    history.push(shapes.slice())
    if (history.length > 200) history.shift()
  }

  function distToShape(s: Shape, x: number, y: number): number {
    const p = s.pts
    if (s.tool === 'rect' || s.tool === 'ellipse') {
      const [x0, y0, x1, y1] = [p[0], p[1], p[p.length - 2], p[p.length - 1]]
      const l = Math.min(x0, x1), r = Math.max(x0, x1), t = Math.min(y0, y1), b = Math.max(y0, y1)
      const inside = x >= l && x <= r && y >= t && y <= b
      const edge = Math.min(Math.abs(x - l), Math.abs(x - r), Math.abs(y - t), Math.abs(y - b))
      return inside ? edge : Math.hypot(Math.max(l - x, 0, x - r), Math.max(t - y, 0, y - b))
    }
    let best = Infinity
    for (let i = 0; i + 3 < p.length; i += 2) {
      const ax = p[i], ay = p[i + 1], bx = p[i + 2], by = p[i + 3]
      const dx = bx - ax, dy = by - ay
      const len = dx * dx + dy * dy || 1
      const k = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len))
      best = Math.min(best, Math.hypot(x - (ax + k * dx), y - (ay + k * dy)))
    }
    if (p.length === 2) best = Math.hypot(x - p[0], y - p[1])
    return best
  }

  const eraseAt = (x: number, y: number): void => {
    const r = [10, 18, 30][st.size - 1]
    let changed = false
    for (let i = shapes.length - 1; i >= 0; i--) {
      if (distToShape(shapes[i], x, y) <= r + shapes[i].width / 2) {
        shapes.splice(i, 1)
        changed = true
      }
    }
    if (changed) render()
  }

  c.addEventListener('pointerdown', (e) => {
    if (!st.active || e.button !== 0) return
    c.setPointerCapture(e.pointerId)
    if (st.tool === 'eraser') {
      snapshot()
      erasing = true
      eraseAt(e.clientX, e.clientY)
      return
    }
    const color = st.tool === 'highlighter' ? HL_COLORS[st.color] || st.color : st.color
    live = { tool: st.tool, color, width: widthFor(st.tool, st.size), pts: [e.clientX, e.clientY] }
    render()
  })
  c.addEventListener('pointermove', (e) => {
    if (st.tool === 'eraser') {
      const r = [10, 18, 30][st.size - 1]
      Object.assign(ring.style, { display: st.active ? 'block' : 'none', left: `${e.clientX - r}px`, top: `${e.clientY - r}px`, width: `${r * 2}px`, height: `${r * 2}px` })
    }
    if (erasing) {
      eraseAt(e.clientX, e.clientY)
      return
    }
    if (!live) return
    const p = live.pts
    if (live.tool === 'pen' || live.tool === 'highlighter') {
      const lx = p[p.length - 2]
      const ly = p[p.length - 1]
      if (Math.hypot(e.clientX - lx, e.clientY - ly) < 1.5) return
      p.push(e.clientX, e.clientY)
    } else {
      live.pts = [p[0], p[1], e.clientX, e.clientY]
    }
    render()
  })
  const end = (): void => {
    if (erasing) {
      erasing = false
      return
    }
    if (!live) return
    snapshot()
    shapes.push(live)
    live = null
    render()
  }
  c.addEventListener('pointerup', end)
  c.addEventListener('pointercancel', end)

  api.on('overlay:draw', (d) => {
    const prevBoard = st.board
    st = d as DrawState
    document.body.classList.toggle('drawing', st.active)
    document.body.dataset.tool = st.tool
    if (st.tool !== 'eraser' || !st.active) ring.style.display = 'none'
    if (!st.active && live) end()
    if (prevBoard !== st.board) render()
  })
  api.on('overlay:drawCmd', (cmd) => {
    if (cmd === 'undo') {
      const prev = history.pop()
      if (prev) {
        shapes.length = 0
        shapes.push(...prev)
      }
    } else if (cmd === 'clear') {
      if (shapes.length) snapshot()
      shapes.length = 0
    }
    render()
  })
  window.addEventListener('keydown', (e) => {
    const patch = drawKeys(e, st)
    if (patch) {
      e.preventDefault()
      api.drawSet(patch)
    }
  })
  window.addEventListener('resize', resize)
  resize()
}

if (mode === 'drawbar') {
  let st: DrawState = { tool: 'pen', color: COLORS[0], size: 2, board: 'none', active: true }
  const bar = el('div', 'drawbar')
  document.body.appendChild(bar)
  const TOOLS: [Tool, string, string][] = [
    ['pen', '&#9998;', 'Pen (P)'],
    ['highlighter', '&#9646;', 'Highlighter (H)'],
    ['arrow', '&#10138;', 'Arrow (A)'],
    ['rect', '&#9645;', 'Box (R)'],
    ['ellipse', '&#9711;', 'Circle (O)'],
    ['eraser', '&#9003;', 'Eraser (E)']
  ]
  const render = (): void => {
    bar.innerHTML = ''
    const grip = el('span', 'grip', '&#8942;&#8942;')
    grip.title = 'Drag to move'
    bar.appendChild(grip)
    for (const [t, icon, title] of TOOLS) {
      const b = el('button', `tool ${st.tool === t ? 'on' : ''}`, icon) as HTMLButtonElement
      b.title = title
      b.onclick = () => api.drawSet({ tool: t })
      bar.appendChild(b)
    }
    bar.appendChild(el('span', 'sep'))
    COLORS.forEach((col, i) => {
      const b = el('button', `swatch ${st.color === col ? 'on' : ''}`) as HTMLButtonElement
      b.style.background = col
      b.title = `Colour (${i + 1})`
      b.onclick = () => api.drawSet({ color: col })
      bar.appendChild(b)
    })
    bar.appendChild(el('span', 'sep'))
    for (const sz of [1, 2, 3] as const) {
      const b = el('button', `size ${st.size === sz ? 'on' : ''}`) as HTMLButtonElement
      const d = el('i')
      d.style.width = d.style.height = `${[4, 8, 13][sz - 1]}px`
      b.appendChild(d)
      b.title = ['Thin', 'Medium', 'Thick'][sz - 1] + ' ([ and ])'
      b.onclick = () => api.drawSet({ size: sz })
      bar.appendChild(b)
    }
    bar.appendChild(el('span', 'sep'))
    const wb = el('button', `text ${st.board === 'white' ? 'on' : ''}`, 'Whiteboard') as HTMLButtonElement
    wb.title = 'Blank white page to draw on (W). Press again to go back to the screen.'
    wb.onclick = () => api.drawSet({ board: st.board === 'white' ? 'none' : 'white' })
    const bb = el('button', `text ${st.board === 'black' ? 'on' : ''}`, 'Blackboard') as HTMLButtonElement
    bb.title = 'Blank dark page to draw on (B)'
    bb.onclick = () => api.drawSet({ board: st.board === 'black' ? 'none' : 'black' })
    const undo = el('button', 'tool', '&#8630;') as HTMLButtonElement
    undo.title = 'Undo (Ctrl+Z)'
    undo.onclick = () => api.drawSet({ cmd: 'undo' })
    const clear = el('button', 'text', 'Clear') as HTMLButtonElement
    clear.title = 'Erase everything (Delete)'
    clear.onclick = () => api.drawSet({ cmd: 'clear' })
    const done = el('button', 'text done', 'Done') as HTMLButtonElement
    done.title = 'Stop drawing and use your PC normally (Esc). Drawings stay until you clear them.'
    done.onclick = () => api.drawSet({ cmd: 'done' })
    bar.append(wb, bb, undo, clear, done)
  }
  api.on('overlay:draw', (d) => {
    st = d as DrawState
    render()
  })
  window.addEventListener('keydown', (e) => {
    const patch = drawKeys(e, st)
    if (patch) {
      e.preventDefault()
      api.drawSet(patch)
    }
  })
  render()
}
