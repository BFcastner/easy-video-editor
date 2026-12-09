export function fmtDur(s: number): string {
  if (!isFinite(s)) return '0:00'
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  const h = Math.floor(m / 60)
  return h ? `${h}:${String(m % 60).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`
}

export function fmtTime(s: number, fps = 30): string {
  const f = Math.floor((s % 1) * fps + 1e-6)
  return `${fmtDur(s)}.${String(f).padStart(2, '0')}`
}
