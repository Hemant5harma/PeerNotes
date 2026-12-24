// One `apply` per setting the desktop shows. Importing
// this module registers them. Every applier must have a visible effect: a
// DOM attribute or CSS variable on <html> (which styles.css and the editor
// theme read), or a call to the main process.

import { call } from './api'
import { registerSetting } from './settings-store'
import { accentVars, themeVars, isThemeFamilyId, isThemeModeSetting } from '@peernotes/shared/palette'
import { customPalette, decodeTheme, type PersonalTheme } from '@peernotes/shared/custom-theme'

function root(): HTMLElement {
  return document.documentElement
}

// Writing font values map onto the bundled families (themes.css: Source Serif 4,
// Atkinson Hyperlegible Next, JetBrains Mono, each with a Noto Devanagari fallback).
const WRITING_FONTS: Record<string, string> = {
  serif: 'var(--font-serif)',
  sans: 'var(--font-sans)',
  mono: 'var(--font-mono)'
}

/** Whole-app scale and editor font size per text size (S / M / L / XL). */
const TEXT_SIZES: Record<string, { zoom: number; editorPx: number }> = {
  s: { zoom: 0.94, editorPx: 15 },
  m: { zoom: 1, editorPx: 16 },
  l: { zoom: 1.08, editorPx: 18 },
  xl: { zoom: 1.16, editorPx: 20 }
}

const LINE_WIDTHS: Record<string, string> = {
  narrow: 'calc(70ch + 2 * var(--editor-margins, 16px))',
  wide: 'calc(100ch + 2 * var(--editor-margins, 16px))'
}

// Theme: <html data-theme> (family) + <html data-mode> (variant). The main
// process (told by the persistence call in settings-store) sets nativeTheme
// and the window background so the next launch has no white flash.

let personal: PersonalTheme | null = null
let overrides: string[] = []
const systemDark = typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)')
function refreshColours() {
  if (!personal) return
  const mode = root().dataset.mode
  const variant = mode === 'dark' || (mode === 'system' && systemDark && systemDark.matches) ? 'dark' : 'light'
  const { t, a } = customPalette(personal[variant], variant)
  const vars = { ...themeVars(t), ...accentVars(a) }
  overrides = Object.keys(vars)
  for (const [key, value] of Object.entries(vars)) root().style.setProperty(key, value)
}
if (systemDark) systemDark.addEventListener('change', refreshColours)

registerSetting('appearance.theme', (v) => {
  personal = decodeTheme(v)
  if (!personal && overrides.length) {
    for (const key of overrides) root().style.removeProperty(key)
    overrides = []
  }
  root().dataset.theme = isThemeFamilyId(v) ? v : 'default'
  refreshColours()
})

registerSetting('appearance.mode', (v) => {
  root().dataset.mode = isThemeModeSetting(v) ? v : 'system'
  refreshColours()
})

registerSetting('appearance.accent', (v) => {
  root().dataset.accent = String(v)
})

registerSetting('appearance.reduceMotion', (v) => {
  root().dataset.reduceMotion = v === true ? 'on' : 'off'
})

registerSetting('appearance.textSize', (v) => {
  const size = TEXT_SIZES[String(v)] ?? TEXT_SIZES.m
  root().dataset.textSize = String(v)
  root().style.setProperty('--editor-font-size', `${size.editorPx}px`)
  window.peernotes?.setZoomFactor?.(size.zoom)
})

registerSetting('appearance.writingFont', (v) => {
  root().dataset.writingFont = String(v)
  // The editor theme reads --pn-font with a --font fallback.
  root().style.setProperty('--pn-font', WRITING_FONTS[String(v)] ?? WRITING_FONTS.sans)
})

registerSetting('appearance.lineSpacing', (v) => {
  root().style.setProperty('--editor-line-spacing', String(v))
})

registerSetting('appearance.margins', (v) => {
  root().style.setProperty('--editor-margins', `${v}px`)
})

registerSetting('appearance.lineWidth', (v) => {
  root().dataset.lineWidth = String(v)
  root().style.setProperty('--editor-line-width', LINE_WIDTHS[String(v)] ?? LINE_WIDTHS.narrow)
})

// "Open notes in": read by App when a note is opened.
registerSetting('editor.openIn', (v) => {
  root().dataset.openIn = String(v)
})

registerSetting('editor.toolbar', (v) => {
  root().dataset.toolbar = v === false ? 'off' : 'on'
})

registerSetting('editor.focusMode', (v) => {
  root().dataset.focusMode = v === true ? 'on' : 'off'
})

registerSetting('editor.focusUnit', (v) => {
  root().dataset.focusUnit = String(v)
})

registerSetting('editor.typewriterScrolling', (v) => {
  root().dataset.typewriterScrolling = v === true ? 'on' : 'off'
})

registerSetting('editor.spellCheck', (v) => {
  root().dataset.spellCheck = v === true ? 'on' : 'off'
})

// Spelling languages (device): the main process applies them to the spell
// checker (empty = system language; macOS ignores the call and uses the OS
// setting). The row in Settings reads the available list from spell.languages.
registerSetting('editor.spellLanguages', async (v) => {
  const codes = Array.isArray(v) ? v.filter((c): c is string => typeof c === 'string') : []
  root().dataset.spellLanguages = codes.length > 0 ? codes.join(',') : 'system'
  try {
    await call('spell.setLanguages', { codes })
  } catch {
    // An unknown or stale code is rejected by the main process; the stored value stays.
  }
})

// "Keep original image quality" (Editor): read by NoteEditor when it creates
// the editor and dispatched to it on change. Exposed on <html> so the setting
// always has a visible effect (and the coverage test can see one).
registerSetting('editor.originalImages', (v) => {
  root().dataset.originalImages = v === true ? 'on' : 'off'
})

// "Show other people's cursors": read by NoteEditor and exposed on <html>.
registerSetting('editor.showCursors', (v) => {
  root().dataset.showCursors = v === true ? 'on' : 'off'
})

// "Confirm before deleting notes": read by App when a note delete is requested.
registerSetting('notes.confirmDelete', (v) => {
  root().dataset.confirmDelete = v === false ? 'off' : 'on'
})

// Stored in the main process (login item), so this applier persists itself.
registerSetting(
  'sync.startAtLogin',
  async (v) => {
    root().dataset.startAtLogin = v === true ? 'on' : 'off'
    await call('app.setSettings', { startAtLogin: v === true })
  },
  {
    persist: false,
    load: async () => (await call<{ startAtLogin: boolean }>('app.getSettings', {})).startAtLogin
  }
)

// The editor package will read this to block remote images; until it does,
// the flag is exposed as <html data-web-images>, the 'peernotes:setting'
// window event and window.__peernotesSettings.values['privacy.webImages'].
registerSetting('privacy.webImages', (v) => {
  root().dataset.webImages = v === true ? 'on' : 'off'
})
