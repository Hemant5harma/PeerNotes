// Memory for screens that unmount and remount: App.tsx renders only the top
// route of the nav stack, so a screen unmounts when another is pushed and
// mounts again on the way back — local useState is lost on the return. This
// module keeps the small bits worth restoring (the last search query, each
// note's editor mode, note excerpts, applied scrollTo jumps) in module-level
// state that lives for the app run only; nothing is persisted to disk.
// Pure data, no imports — node tests can load this file directly.

// Last query typed on the Search screen ('' = fresh search).
let lastSearchQuery = ''

// Bounded LRU-style maps: re-setting a key moves it to the newest end, and
// once the cap is exceeded the oldest insertion is dropped.
function remember<V>(map: Map<string, V>, key: string, value: V, cap: number): void {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > cap) {
    const oldest: string | undefined = map.keys().next().value
    if (oldest === undefined) return
    map.delete(oldest)
  }
}

const EDITOR_MODE_CAP = 200
const editorModes = new Map<string, string>()

export function getLastSearchQuery(): string {
  return lastSearchQuery
}

export function setLastSearchQuery(query: string): void {
  lastSearchQuery = query
}

// The editor's live/reading mode, remembered per note. M is the caller's
// mode union; only values of that union are ever stored.
export function getEditorMode<M extends string>(spaceId: string, noteId: string): M | undefined {
  return editorModes.get(`${spaceId}:${noteId}`) as M | undefined
}

export function setEditorMode(spaceId: string, noteId: string, mode: string): void {
  remember(editorModes, `${spaceId}:${noteId}`, mode, EDITOR_MODE_CAP)
}

// Note excerpts are keyed by note id + last-update stamp, so a changed note
// misses the cache and a remount of an unchanged note hits it.
export function excerptKey(noteId: string, updatedAt: number | string | undefined): string {
  return `${noteId}:${updatedAt ?? ''}`
}

const EXCERPT_CAP = 500
const excerpts = new Map<string, string>()

export function getExcerpt(key: string): string | undefined {
  return excerpts.get(key)
}

export function setExcerpt(key: string, text: string): void {
  remember(excerpts, key, text, EXCERPT_CAP)
}

// A scrollTo from the editor's route params must fire only the first time
// that (spaceId, noteId, scrollTo) is shown in this app run — a remount after
// the image viewer or History must not yank the user back to that line.
const scrollApplied = new Set<string>()

// Returns true when the key was not applied before (and records it).
export function markScrollApplied(key: string): boolean {
  if (scrollApplied.has(key)) return false
  scrollApplied.add(key)
  return true
}

// Tests only: clear everything, as if the app had just started.
export function __resetScreenMemory(): void {
  lastSearchQuery = ''
  editorModes.clear()
  excerpts.clear()
  scrollApplied.clear()
}
