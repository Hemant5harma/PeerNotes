// Settings store. No React here, so the coverage test can
// import it in Node. The SCHEMA (packages/shared/src/settings.ts) says which
// settings the desktop shows; this module holds the values and the registry of
// `apply` functions. The two are deliberately separate sources: the coverage
// test fails when a shown key has no registered applier.
//
// Persistence: values live in the main process (settings.json -> prefs) so the
// next launch can paint the right theme before the renderer starts. Keys with
// their own backing store (start at login) register a `load` and persist
// inside their applier instead.

import { settingsSchema, isValidSettingValue, type SettingEntry, type SettingsSchema } from '@peernotes/shared/settings'
import { call } from './api'

export type Apply = (value: unknown) => void | Promise<void>

interface Registered {
  apply: Apply
  /** Load the persisted value (keys that are not stored in prefs). */
  load?: () => Promise<unknown>
  /** false when the applier persists the value itself. */
  persist: boolean
}

const registry = new Map<string, Registered>()
const values = new Map<string, unknown>()
const listeners = new Set<() => void>()

const schema = settingsSchema as unknown as SettingsSchema

export function registerSetting(
  key: string,
  apply: Apply,
  opts: { load?: () => Promise<unknown>; persist?: boolean } = {}
): void {
  registry.set(key, { apply, load: opts.load, persist: opts.persist !== false })
}

/** Keys that have a registered `apply`. */
export function appliedKeys(): string[] {
  return [...registry.keys()]
}

function entryFor(key: string): SettingEntry | undefined {
  return schema[key]
}

export function getSetting<T = unknown>(key: string): T {
  if (values.has(key)) return values.get(key) as T
  return entryFor(key)?.default as T
}

/** Snapshot of every current value (for diagnostics and the QA scripts). */
export function allSettingValues(): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of registry.keys()) out[key] = getSetting(key)
  return out
}

export function subscribeSettings(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

function notify(key: string, value: unknown): void {
  for (const fn of [...listeners]) fn()
  // The editor package (and anything else) can listen for changes without
  // importing this module, e.g. the web-images switch.
  if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
    window.dispatchEvent(new CustomEvent('peernotes:setting', { detail: { key, value } }))
  }
}

async function runApply(key: string, value: unknown): Promise<void> {
  const reg = registry.get(key)
  if (!reg) return
  try {
    await reg.apply(value)
  } catch {
    // An applier failing must never break the others.
  }
}

/** Change a setting: validate, apply instantly, persist, notify. */
export async function setSetting(key: string, value: unknown): Promise<void> {
  const entry = entryFor(key)
  const reg = registry.get(key)
  if (!entry || !reg || !isValidSettingValue(entry, value)) return
  values.set(key, value)
  notify(key, value)
  await runApply(key, value)
  if (reg.persist) {
    try {
      await call('app.setPref', { key, value })
    } catch {
      // Applied for this session; persisting failed.
    }
  }
}

/** Put the given keys back to their schema defaults. */
export async function resetSettings(keys: readonly string[]): Promise<void> {
  for (const key of keys) {
    const entry = entryFor(key)
    if (entry) await setSetting(key, entry.default)
  }
}

/**
 * Load every registered setting and apply it. `prefs` is the synchronous
 * snapshot the main process hands the preload (so the first paint is right);
 * unknown, removed or invalid stored keys are ignored.
 */
export async function initSettings(prefs: Record<string, unknown> = {}): Promise<void> {
  const pending: Promise<void>[] = []
  for (const [key, reg] of registry) {
    const entry = entryFor(key)
    if (!entry) continue
    const stored = prefs[key]
    const initial = isValidSettingValue(entry, stored) ? stored : entry.default
    values.set(key, initial)
    if (reg.load) {
      // The backing store owns the value: read it BEFORE applying anything,
      // otherwise applying the default would overwrite what was saved.
      pending.push(
        reg.load().then(
          (v) => {
            const loaded = isValidSettingValue(entry, v) ? v : entry.default
            values.set(key, loaded)
            notify(key, loaded)
            return runApply(key, loaded)
          },
          () => runApply(key, initial)
        )
      )
    } else {
      pending.push(runApply(key, initial))
    }
  }
  await Promise.all(pending)
  for (const [key, value] of values) notify(key, value)
}
