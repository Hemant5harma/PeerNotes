import * as LegacyFileSystem from 'expo-file-system/legacy'

import { parseSelectedSpace, serializeSelectedSpace } from './selectedSpaceFormat'

export { parseSelectedSpace, serializeSelectedSpace }

// Remember the selected space across Home unmounts and app restarts (change
// mobile-remember-space): the id lives in memory and in selected-space.json in
// the document directory. File I/O follows settings.tsx — every error is
// swallowed; a missing or broken file just means "no remembered space" and
// Home falls back to the personal space.

const SELECTED_SPACE_FILE = 'selected-space.json'

function documentUri(): string {
  return (LegacyFileSystem as { documentDirectory?: string | null }).documentDirectory ?? ''
}

async function readFile(): Promise<string | null> {
  const base = documentUri()
  if (base === '') return null
  try {
    return await LegacyFileSystem.readAsStringAsync(base + SELECTED_SPACE_FILE)
  } catch {
    return null
  }
}

async function writeFile(text: string): Promise<void> {
  const base = documentUri()
  if (base === '') return
  try {
    await LegacyFileSystem.writeAsStringAsync(base + SELECTED_SPACE_FILE, text)
  } catch {
    // The current space stays selected in memory.
  }
}

let current: string | null = null
let loaded = false
// True once setSelectedSpace ran before the load finished: the in-memory
// value wins and the file must not overwrite it.
let overridden = false
// Concurrent callers share one load; the file is read at most once.
let loadPromise: Promise<string | null> | null = null
// File writes are chained so they land in the order they were made.
let writeChain: Promise<void> = Promise.resolve()

export function loadSelectedSpace(): Promise<string | null> {
  if (loaded) return Promise.resolve(current)
  if (loadPromise === null) {
    loadPromise = (async () => {
      try {
        const text = await readFile()
        if (!overridden && text !== null) {
          current = parseSelectedSpace(text)
        }
      } finally {
        loaded = true
      }
      return current
    })()
  }
  return loadPromise
}

export function getSelectedSpace(): string | null {
  return current
}

export function isSelectedSpaceLoaded(): boolean {
  return loaded
}

export function setSelectedSpace(id: string | null): void {
  if (current === id) return
  if (!loaded) overridden = true
  current = id
  writeChain = writeChain.then(() => writeFile(serializeSelectedSpace(id))).catch(() => {})
}
