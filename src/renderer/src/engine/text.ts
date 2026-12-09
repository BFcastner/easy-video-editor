import type { TextProps, TextStyle } from '@shared/types'

export const FONTS = ['Arial', 'Segoe UI', 'Impact', 'Verdana', 'Georgia', 'Trebuchet MS', 'Tahoma', 'Comic Sans MS', 'Courier New', 'Times New Roman']

export const TEXT_STYLES: { id: TextStyle; label: string; hint: string }[] = [
  { id: 'caption', label: 'Caption', hint: 'White text with outline, bottom of screen' },
  { id: 'title', label: 'Title', hint: 'Big bold text in the middle' },
  { id: 'lowerthird', label: 'Lower third', hint: 'Name tag with a dark box' },
  { id: 'bold', label: 'Bold meme', hint: 'Impact font, top of screen' }
]

export function textPreset(style: TextStyle): TextProps {
  const base: TextProps = {
    text: 'Your text here',
    font: 'Arial',
    size: 0.065,
    color: '#ffffff',
    bold: true,
    italic: false,
    outline: true,
    outlineColor: '#000000',
    box: false,
    boxColor: '#000000',
    boxOpacity: 0.6,
    shadow: false,
    align: 'center',
    x: 0.5,
    y: 0.85
  }
  switch (style) {
    case 'title':
      return { ...base, text: 'Title', size: 0.12, y: 0.5, outline: false, shadow: true }
    case 'lowerthird':
      return { ...base, text: 'Name\nDescription', size: 0.05, align: 'left', x: 0.06, y: 0.8, outline: false, box: true, boxOpacity: 0.7 }
    case 'bold':
      return { ...base, text: 'WHEN YOU...', font: 'Impact', size: 0.1, y: 0.13, bold: false, outlineColor: '#000000' }
    default:
      return base
  }
}

function hexToRgba(hex: string, a: number): string {
  const h = hex.replace('#', '')
  const v = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16)
  return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${a})`
}

/** Break text into lines that fit maxWidth. */
function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const out: string[] = []
  for (const para of text.split('\n')) {
    const words = para.split(' ')
    let line = ''
    for (const w of words) {
      const test = line ? `${line} ${w}` : w
      if (ctx.measureText(test).width > maxWidth && line) {
        out.push(line)
        line = w
      } else line = test
    }
    out.push(line)
  }
  return out
}

/** Bounding box of the text, as fractions of the frame (for the on-screen handles). */
export function drawText(ctx: CanvasRenderingContext2D, t: TextProps, W: number, H: number, alpha = 1): { x: number; y: number; w: number; h: number } {
  const size = Math.max(4, t.size * H)
  ctx.save()
  ctx.globalAlpha *= alpha
  ctx.font = `${t.italic ? 'italic ' : ''}${t.bold ? 'bold ' : ''}${size}px "${t.font}", Arial, sans-serif`
  ctx.textBaseline = 'middle'
  const lines = wrap(ctx, t.text || ' ', W * 0.9)
  const lineH = size * 1.2
  const widths = lines.map((l) => ctx.measureText(l).width)
  const maxW = Math.max(...widths)
  const totalH = lineH * lines.length
  const ax = t.x * W
  const top = t.y * H - totalH / 2
  const leftOf = (w: number): number => (t.align === 'left' ? ax : t.align === 'right' ? ax - w : ax - w / 2)
  const pad = size * 0.3
  if (t.box) {
    ctx.fillStyle = hexToRgba(t.boxColor, t.boxOpacity)
    const bx = leftOf(maxW) - pad
    const r = size * 0.15
    ctx.beginPath()
    ctx.roundRect(bx, top - pad * 0.6, maxW + pad * 2, totalH + pad * 1.2, r)
    ctx.fill()
  }
  lines.forEach((line, i) => {
    const x = leftOf(widths[i])
    const y = top + lineH * (i + 0.5)
    if (t.shadow) {
      ctx.shadowColor = 'rgba(0,0,0,0.7)'
      ctx.shadowBlur = size * 0.15
      ctx.shadowOffsetY = size * 0.05
    }
    if (t.outline) {
      ctx.lineJoin = 'round'
      ctx.lineWidth = Math.max(2, size * 0.12)
      ctx.strokeStyle = t.outlineColor
      ctx.strokeText(line, x, y)
      ctx.shadowColor = 'transparent'
    }
    ctx.fillStyle = t.color
    ctx.fillText(line, x, y)
    ctx.shadowColor = 'transparent'
  })
  ctx.restore()
  const bx = leftOf(maxW) - pad
  return { x: bx / W, y: (top - pad * 0.6) / H, w: (maxW + pad * 2) / W, h: (totalH + pad * 1.2) / H }
}

/** Render a text clip to a full-frame transparent PNG for export. */
export async function renderTextPng(t: TextProps, W: number, H: number): Promise<ArrayBuffer> {
  const c = new OffscreenCanvas(W, H)
  const ctx = c.getContext('2d') as unknown as CanvasRenderingContext2D
  drawText(ctx, t, W, H, 1)
  const blob = await c.convertToBlob({ type: 'image/png' })
  return blob.arrayBuffer()
}
