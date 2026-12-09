import { createRoot } from 'react-dom/client'
import { App } from './App'
import './styles.css'

createRoot(document.getElementById('root')!).render(<App />)

// Handy for troubleshooting from the developer console.
import { useStore, useTime } from './store'
import { engine } from './engine/preview'
;(window as unknown as Record<string, unknown>).__eve = { useStore, useTime, engine }
