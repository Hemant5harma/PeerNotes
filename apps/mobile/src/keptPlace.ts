import * as LegacyFileSystem from 'expo-file-system/legacy'

// "Keep my place": one remembered reading position, shown as Home's Resume
// card. It lives in memory and in kept-place.json in the document directory,
// so it survives app restarts. File errors are swallowed like selectedSpace.ts:
// a missing or broken file just means nothing is kept.

export interface KeptPlace {
  spaceId: string
  noteId: string
  title: string
  // First sentence near the kept position, for the card.
  excerpt: string
  // 1-based Markdown line to scroll back to (the editor's scrollTo param).
  line: number
  keptAt: number
}

const KEPT_PLACE_FILE = 'kept-place.json'

export function parseKeptPlace(text: string): KeptPlace | null {
  try {
    const v = JSON.parse(text) as Partial<KeptPlace> | null
    if (
      v &&
      typeof v.spaceId === 'string' &&
      typeof v.noteId === 'string' &&
      typeof v.title === 'string' &&
      typeof v.excerpt === 'string' &&
      typeof v.line === 'number' &&
      Number.isInteger(v.line) &&
      typeof v.keptAt === 'number'
    ) {
      return {
        spaceId: v.spaceId,
        noteId: v.noteId,
        title: v.title,
        excerpt: v.excerpt,
        line: v.line,
        keptAt: v.keptAt
      }
    }
  } catch {
    // Invalid JSON has no saved position.
  }
  return null
}

function fileUri(): string {
  const base = (LegacyFileSystem as { documentDirectory?: string | null }).documentDirectory ?? ''
  return base === '' ? '' : base + KEPT_PLACE_FILE
}

let current: KeptPlace | null = null
let loadPromise: Promise<KeptPlace | null> | null = null
let overridden = false
let writeChain: Promise<void> = Promise.resolve()
const listeners = new Set<(place: KeptPlace | null) => void>()

export function loadKeptPlace(): Promise<KeptPlace | null> {
  if (loadPromise === null) {
    loadPromise = (async () => {
      const uri = fileUri()
      if (uri === '' || overridden) return current
      try {
        const parsed = parseKeptPlace(await LegacyFileSystem.readAsStringAsync(uri))
        if (!overridden) current = parsed
      } catch {
        // A fresh install has no saved position file.
      }
      return current
    })()
  }
  return loadPromise
}

export function getKeptPlace(): KeptPlace | null {
  return current
}

function save(place: KeptPlace | null): void {
  overridden = true
  current = place
  for (const listener of listeners) listener(place)
  writeChain = writeChain
    .then(async () => {
      const uri = fileUri()
      if (uri === '') return
      if (place === null) await LegacyFileSystem.deleteAsync(uri, { idempotent: true })
      else await LegacyFileSystem.writeAsStringAsync(uri, JSON.stringify(place))
    })
    .catch(() => {})
}

export function keepPlace(place: Omit<KeptPlace, 'keptAt'>): void {
  save({ ...place, keptAt: Date.now() })
}

// Clears only when the kept place belongs to that note (or any, with no args).
export function clearKeptPlace(spaceId?: string, noteId?: string): void {
  if (current === null) return
  if (spaceId !== undefined && (current.spaceId !== spaceId || current.noteId !== noteId)) return
  save(null)
}

export function subscribeKeptPlace(listener: (place: KeptPlace | null) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
