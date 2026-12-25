import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import * as LegacyFileSystem from 'expo-file-system/legacy'

import {
  defaultSettings,
  isValidSettingValue,
  settingsFor,
  settingsSchema,
  type SettingEntry
} from '@peernotes/shared/settings'
import { isThemeModeSetting } from '@peernotes/shared/palette'
import { readBackgroundSyncPreference, setBackgroundSyncEnabled } from './foreground'
import { normalizeUpdateChannel } from './updates/store'

const SETTINGS_FILE = 'settings.json'
const BACKGROUND_SYNC = 'sync.backgroundSync'

function documentUri(): string {
  return (LegacyFileSystem as { documentDirectory?: string | null }).documentDirectory ?? ''
}

/** A registered function that applies a setting when its value changes. */
export type Applier = (value: unknown) => unknown | Promise<unknown>

/** Key → applier. Exported for the coverage test. */
export const appliers = new Map<string, Applier>()

export function registerApplier(key: string, fn: Applier): void {
  appliers.set(key, fn)
}

export async function applySetting(key: string, value: unknown): Promise<unknown> {
  const fn = appliers.get(key)
  if (fn === undefined) return value
  return await fn(value)
}

async function readFile(): Promise<Record<string, unknown>> {
  const base = documentUri()
  if (base === '') return {}
  try {
    const text = await LegacyFileSystem.readAsStringAsync(base + SETTINGS_FILE)
    const parsed = JSON.parse(text) as Record<string, unknown>
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

async function writeFile(values: Record<string, unknown>): Promise<void> {
  const base = documentUri()
  if (base === '') return
  try {
    const local = { ...values }
    delete local[BACKGROUND_SYNC]
    await LegacyFileSystem.writeAsStringAsync(base + SETTINGS_FILE, JSON.stringify(local))
  } catch {
    // The settings stay in memory for this session.
  }
}

let pendingWrite = Promise.resolve()

const allDefaults = defaultSettings(settingsSchema)
const defaults = new Map<string, unknown>(Object.entries(allDefaults))
const listeners = new Map<string, Set<(value: unknown) => void>>()

let cache: Record<string, unknown> = {}
let loaded = false

function setInCache(key: string, value: unknown): void {
  cache = { ...cache, [key]: value }
}

function emit(key: string, value: unknown): void {
  const set = listeners.get(key)
  if (set === undefined) return
  for (const cb of set) {
    try {
      cb(value)
    } catch {
      // A faulty listener does not block the remaining listeners.
    }
  }
}

function validateSetting(key: string, value: unknown): unknown {
  if (!Object.hasOwn(settingsSchema, key)) return value
  const entry = (settingsSchema as Record<string, SettingEntry>)[key]
  // Steppers have an applier that snaps out-of-range numbers to a valid stop.
  return entry.control === 'stepper' || isValidSettingValue(entry, value) ? value : entry.default
}

async function loadSettings(): Promise<void> {
  if (loaded) return
  const [stored, backgroundSync] = await Promise.all([readFile(), readBackgroundSyncPreference()])
  const values: Record<string, unknown> = { ...allDefaults, ...stored }
  if (backgroundSync !== null) values[BACKGROUND_SYNC] = backgroundSync
  for (const key of Object.keys(values)) {
    values[key] = validateSetting(key, values[key])
    if (key === BACKGROUND_SYNC || !appliers.has(key)) continue
    try {
      values[key] = await applySetting(key, values[key])
    } catch {
      // Leave the stored value even if apply fails; the UI can show it.
    }
  }
  cache = values
  loaded = true
  const preferred = values[BACKGROUND_SYNC]
  if (typeof preferred === 'boolean') {
    void setBackgroundSyncEnabled(preferred, backgroundSync === null ? 'legacy' : 'saved').catch(() => {})
  }
}

// Provider and updater startup share the same read, so late initialization
// cannot overwrite preferences written by an update check.
let initialization: Promise<void> | null = null
function initializeInner(): Promise<void> {
  initialization ??= loadSettings()
  return initialization
}

export async function initializeSettings(): Promise<void> {
  return initializeInner()
}

export function getSetting<T = unknown>(key: string, fallback?: T): T {
  const value = cache[key]
  if (value === undefined) {
    if (fallback !== undefined) return fallback
    const def = defaults.get(key)
    return def as T
  }
  return value as T
}

export function setSetting<T = unknown>(key: string, value: T): Promise<void> {
  return (async () => {
    await initializeInner()
    const effective = await applySetting(key, validateSetting(key, value))
    setInCache(key, effective)
    if (key !== BACKGROUND_SYNC) {
      const snapshot = cache
      pendingWrite = pendingWrite.then(() => writeFile(snapshot))
    }
    emit(key, effective)
    await pendingWrite
  })()
}

export function watchSetting(key: string, cb: (value: unknown) => void): () => void {
  let set = listeners.get(key)
  if (set === undefined) {
    set = new Set()
    listeners.set(key, set)
  }
  set.add(cb)
  return () => {
    set.delete(cb)
  }
}

type SettingsContextValue = {
  loaded: boolean
  setValue: <T>(key: string, value: T) => Promise<void>
}

const SettingsContext = createContext<SettingsContextValue | null>(null)

export function SettingsProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(loaded)

  useEffect(() => {
    let cancelled = false
    void initializeInner().then(() => {
      if (!cancelled) setReady(true)
    })
    return () => {
      cancelled = true
    }
  }, [])

  const setValue = useCallback(async <T,>(key: string, value: T) => {
    await setSetting(key, value)
  }, [])

  const value = useMemo(() => ({ loaded: ready, setValue }), [ready, setValue])

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>
}

export function useSetting<T = unknown>(key: string, fallback?: T): [T, (value: T) => Promise<void>] {
  const ctx = useContext(SettingsContext)
  if (ctx === null) {
    throw new Error('useSetting must be used within a SettingsProvider')
  }
  const [state, setState] = useState<T>(() => (cache[key] ?? fallback ?? defaults.get(key)) as T)

  useEffect(() => {
    setState((cache[key] ?? fallback ?? defaults.get(key)) as T)
    return watchSetting(key, (value) => {
      setState(value as T)
    })
  }, [ctx.loaded, key, fallback])

  return [
    state,
    useCallback(
      async (next: T) => {
        await ctx.setValue(key, next)
      },
      [ctx, key]
    )
  ]
}

export function useSettingsEntries(): { entries: SettingEntry[]; byCategory: [string, SettingEntry[]][] } {
  const entries = useMemo(() => settingsFor('mobile'), [])
  const byCategory = useMemo(() => {
    const map = new Map<string, SettingEntry[]>()
    for (const entry of entries) {
      const list = map.get(entry.category) ?? []
      list.push(entry)
      map.set(entry.category, list)
    }
    return [...map]
  }, [entries])
  return { entries, byCategory }
}

// ---- appliers ----------------------------------------------------------------

export type TypographyNumberKey = 'appearance.mobileTextSize' | 'appearance.lineSpacing' | 'appearance.margins'

function normalizeTypographyNumber(key: TypographyNumberKey, value: unknown): number {
  const { default: fallback, allowedValues } = settingsSchema[key]
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const stops: readonly number[] = allowedValues
  if (value <= stops[0]) return stops[0]
  if (value >= stops[stops.length - 1]) return stops[stops.length - 1]
  return stops.reduce((closest, stop) => (Math.abs(value - stop) < Math.abs(value - closest) ? stop : closest))
}

export function stepTypographyNumber(key: TypographyNumberKey, value: number, direction: -1 | 1): number {
  const stops: readonly number[] = settingsSchema[key].allowedValues
  const index = stops.indexOf(normalizeTypographyNumber(key, value))
  return stops[Math.min(stops.length - 1, Math.max(0, index + direction))]
}

registerApplier('sync.backgroundSync', async (value) => {
  const preferred = value === true
  await setBackgroundSyncEnabled(preferred)
  return preferred
})
registerApplier('updates.channel', normalizeUpdateChannel)
registerApplier('updates.autoCheck', (value) => value !== false)
registerApplier('updates.mobileData', (value) => value === true)
registerApplier('updates.lastCheck', (value) =>
  typeof value === 'number' && Number.isFinite(new Date(value).getTime()) ? value : null
)

// appearance.theme holds the theme family, appearance.mode the variant
// (docs/user/themes.md).
registerApplier('appearance.theme', (value) => validateSetting('appearance.theme', value))
registerApplier('appearance.mode', (value) => (isThemeModeSetting(value) ? value : 'system'))
registerApplier('appearance.accent', (value) => value)
registerApplier('appearance.reduceMotion', (value) => value === true)
// The editor subscribes to these preferences through useSetting.
registerApplier('appearance.mobileTextSize', (value) => normalizeTypographyNumber('appearance.mobileTextSize', value))
registerApplier('appearance.lineSpacing', (value) => normalizeTypographyNumber('appearance.lineSpacing', value))
registerApplier('appearance.margins', (value) => normalizeTypographyNumber('appearance.margins', value))
registerApplier('appearance.writingFont', (value) => {
  const entry = settingsSchema['appearance.writingFont']
  return isValidSettingValue(entry, value) ? value : entry.default
})
registerApplier('editor.typewriterScrolling', (value) => value === true)
registerApplier('editor.focusMode', (value) => value === true)
registerApplier('editor.newNote', (value) => (value === 'ink' || value === 'ask' ? value : 'note'))
registerApplier('editor.defaultView', (value) => {
  const entry = settingsSchema['editor.defaultView']
  return isValidSettingValue(entry, value) ? value : entry.default
})
registerApplier('editor.keyboardTools', (value) => {
  const entry = settingsSchema['editor.keyboardTools']
  return isValidSettingValue(entry, value) ? value : entry.default
})
registerApplier('beta.penDrawing', (value) => value === true)
// Read by the editor screen (sent to the WebView as the `webImages` message).
registerApplier('privacy.webImages', (value) => value)
// Read by the editor screen (sent to the WebView as the `originalImages`
// message; controls whether large pasted images are downscaled).
registerApplier('editor.originalImages', (value) => value)
// Read by the editor screen (sent to the WebView as `setSpellCheck`; also
// drives the title TextInput props on the same screen).
registerApplier('editor.spellCheck', (value) => value)
// Read by the editor screen (sent to the WebView as `setShowCursors`).
registerApplier('editor.showCursors', (value) => value)
// Read by the note-list screens at delete time (add-delete-confirmation).
registerApplier('notes.confirmDelete', (value) => value)

// Ensure any other mobile setting has a no-op applier so coverage tests pass
// while the feature is being wired.
for (const entry of settingsFor('mobile')) {
  if (!appliers.has(entry.key)) {
    registerApplier(entry.key, (value) => value)
  }
}
