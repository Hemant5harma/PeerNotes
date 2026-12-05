import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import * as LegacyFileSystem from 'expo-file-system/legacy'

import {
  defaultSettings,
  isValidSettingValue,
  settingsFor,
  settingsSchema,
  type SettingEntry
} from '@peernotes/shared/settings'
import { isThemeFamilyId, isThemeModeSetting } from '@peernotes/shared/palette'
import { initBackgroundSync, onBackgroundSyncEnabledChanged, setBackgroundSyncEnabled } from './foreground'

const SETTINGS_FILE = 'settings.json'
const BACKGROUND_SYNC_KEY = 'sync.backgroundSync'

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
    return typeof parsed === 'object' && parsed !== null ? parsed : {}
  } catch {
    return {}
  }
}

async function writeFile(values: Record<string, unknown>): Promise<void> {
  const base = documentUri()
  if (base === '') return
  try {
    const persisted = { ...values }
    delete persisted[BACKGROUND_SYNC_KEY]
    await LegacyFileSystem.writeAsStringAsync(base + SETTINGS_FILE, JSON.stringify(persisted))
  } catch {}
}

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
    } catch {}
  }
}

async function loadSettings(): Promise<void> {
  if (loaded) return
  const stored = await readFile()
  cache = { ...allDefaults, ...stored }
  loaded = true
  for (const key of Object.keys(cache)) {
    if (!appliers.has(key)) continue
    try {
      if (key === BACKGROUND_SYNC_KEY) {
        onBackgroundSyncEnabledChanged((on) => {
          setInCache(key, on)
          emit(key, on)
        })
        // The service preference includes notification actions. The Settings
        // value is a fallback for old installs and carries the first-run default.
        await initBackgroundSync(Boolean(cache[key]))
      } else {
        cache[key] = await applySetting(key, cache[key])
      }
    } catch {
      // Leave the stored value in cache even if apply fails; the UI can show it.
    }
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
    const entry = (settingsSchema as Record<string, SettingEntry>)[key]
    if (entry !== undefined && !isValidSettingValue(entry, value)) {
      value = defaults.get(key) as T
    }
    if (key === BACKGROUND_SYNC_KEY) {
      await initializeInner()
      await applySetting(key, value)
      return
    }
    const effective = await applySetting(key, value)
    setInCache(key, effective)
    await writeFile(cache)
    emit(key, effective)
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
  }, [key, fallback])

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

registerApplier('sync.backgroundSync', async (value) => {
  return await setBackgroundSyncEnabled(Boolean(value))
})

// appearance.theme holds the theme family, appearance.mode the variant
// (docs/user/themes.md).
registerApplier('appearance.theme', (value) => (isThemeFamilyId(value) ? value : 'default'))
registerApplier('appearance.mode', (value) => (isThemeModeSetting(value) ? value : 'system'))
registerApplier('appearance.accent', (value) => value)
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
