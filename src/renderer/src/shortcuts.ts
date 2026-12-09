import { useEffect } from 'react'
import { useStore, useTime } from './store'
import { engine } from './engine/preview'
import { newProjectAction, openProject, saveProject } from './projectIO'
import { clipEnd } from '@shared/types'

export const SHORTCUTS: [string, string][] = [
  ['Space', 'Play / pause'],
  ['J / K / L', 'Play backward / stop / play forward (press again for faster)'],
  ['← / →', 'Move one frame (hold Shift for 1 second)'],
  ['↑ / ↓', 'Jump to previous / next cut'],
  ['Home / End', 'Go to start / end'],
  ['S or Ctrl+B', 'Split at the playhead'],
  ['Delete', 'Delete selected clips'],
  ['Ctrl+C / Ctrl+X / Ctrl+V', 'Copy / cut / paste at the playhead'],
  ['Ctrl+D', 'Duplicate selected clips'],
  ['Ctrl+Z / Ctrl+Y', 'Undo / redo'],
  ['Ctrl+A', 'Select everything'],
  ['Click / Ctrl+click / Shift+click', 'Select one / add or remove / select a range'],
  ['Alt+click', 'Select only that clip (not its linked sound)'],
  ['T', 'Add a caption at the playhead'],
  ['M', 'Add or remove a marker'],
  ['N', 'Snapping on / off'],
  ['+ / −', 'Zoom the timeline in / out'],
  ['1 / 2 / 3 / 4', 'Video / Audio / Effects / Record workspace'],
  ['F12 (or F9)', 'Start / stop screen recording, from any app'],
  ['Shift+F12 (or Shift+F9)', 'Pause / resume screen recording'],
  ['Ctrl+I', 'Import media'],
  ['Ctrl+S / Ctrl+Shift+S', 'Save / save as'],
  ['Ctrl+O / Ctrl+N', 'Open / new project'],
  ['Ctrl+E', 'Export video']
]

const FRAME = 1 / 30

export function useShortcuts(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const el = e.target as HTMLElement
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) {
        if (e.key === 'Escape') el.blur()
        return
      }
      const st = useStore.getState()
      if (st.exportOpen || st.busy) return
      const t = useTime.getState().t
      const ctrl = e.ctrlKey || e.metaKey
      const k = e.key.toLowerCase()
      let handled = true
      if (ctrl) {
        if (k === 'z' && !e.shiftKey) st.undo()
        else if (k === 'y' || (k === 'z' && e.shiftKey)) st.redo()
        else if (k === 'c') st.copy()
        else if (k === 'x') st.cut()
        else if (k === 'v') st.paste(t)
        else if (k === 'd') st.duplicate()
        else if (k === 'a') st.selectAll()
        else if (k === 'b') st.splitAt(t)
        else if (k === 's') void saveProject(e.shiftKey)
        else if (k === 'o') void openProject()
        else if (k === 'n') void newProjectAction()
        else if (k === 'e') st.setExportOpen(true)
        else if (k === 'i') void window.api.importDialog().then((p) => st.importPaths(p))
        else handled = false
      } else {
        switch (e.key) {
          case ' ':
            engine.toggle()
            break
          case 'k':
          case 'K':
            engine.pause()
            break
          case 'l':
          case 'L':
            engine.shuttle(1)
            break
          case 'j':
          case 'J':
            engine.shuttle(-1)
            break
          case 'ArrowLeft':
            engine.pause()
            engine.seek(t - (e.shiftKey ? 1 : FRAME))
            break
          case 'ArrowRight':
            engine.pause()
            engine.seek(t + (e.shiftKey ? 1 : FRAME))
            break
          case 'ArrowUp':
          case 'ArrowDown': {
            const edges = [...new Set(st.project.clips.flatMap((c) => [c.start, clipEnd(c)]))].sort((a, b) => a - b)
            const next = e.key === 'ArrowDown' ? edges.find((x) => x > t + 0.001) : [...edges].reverse().find((x) => x < t - 0.001)
            if (next !== undefined) engine.seek(next)
            break
          }
          case 'Home':
            engine.seek(0)
            break
          case 'End':
            engine.seek(1e9)
            break
          case 'Delete':
          case 'Backspace':
            st.deleteSelected()
            break
          case 's':
          case 'S':
            st.splitAt(t)
            break
          case 't':
          case 'T':
            st.addText('caption', t)
            break
          case 'm':
          case 'M':
            st.addMarker(t)
            break
          case 'n':
          case 'N':
            st.setSnapping(!st.snapping)
            st.setToast(`Snapping ${st.snapping ? 'off' : 'on'}`)
            break
          case '=':
          case '+':
            st.setPxPerSec(st.pxPerSec * 1.4)
            break
          case '-':
          case '_':
            st.setPxPerSec(st.pxPerSec / 1.4)
            break
          case '1':
            st.setWorkspace('video')
            break
          case '2':
            st.setWorkspace('audio')
            break
          case '3':
            st.setWorkspace('effects')
            break
          case '4':
            st.setWorkspace('record')
            break
          case 'Escape':
            st.setSelection([])
            break
          default:
            handled = false
        }
      }
      if (handled) e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
