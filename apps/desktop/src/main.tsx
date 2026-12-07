import { createRoot } from 'react-dom/client'
import App from './App'
import { ToastsProvider } from './hooks/useToasts'
import '@fontsource-variable/atkinson-hyperlegible-next'
import '@fontsource-variable/source-serif-4'
import '@fontsource-variable/jetbrains-mono'
import '@fontsource-variable/noto-sans-devanagari'
import '@fontsource-variable/noto-serif-devanagari'
import 'katex/dist/katex.min.css'
import './themes.css'
import './styles.css'
import './settings-appliers'
import { initSettings } from './settings-runtime'

// Apply the saved settings (theme, accent, text size ...) before the first
// paint. The appliers run synchronously inside initSettings; only keys with
// their own backing store (start at login) finish loading afterwards.
void initSettings(window.peernotes?.prefs ?? {})

const el = document.getElementById('root')
if (el)
  createRoot(el).render(
    <ToastsProvider>
      <App />
    </ToastsProvider>
  )
