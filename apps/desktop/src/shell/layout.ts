// Layout and note-list ordering for the desktop shell.
//
// Pure logic only (no DOM, no React) so the coverage test can import it and
// check the stored-value migration and the sort directly.

export type LayoutMode = 'three' | 'two' | 'focus'

/** Layouts that show more than the editor. */
export type PaneLayout = Exclude<LayoutMode, 'focus'>

export type NoteSort = 'edited' | 'created' | 'title'

export const NOTE_SORTS: NoteSort[] = ['edited', 'created', 'title']

/** Human labels for the note-list sort control. */
export const NOTE_SORT_LABELS: Record<NoteSort, string> = {
  edited: 'Edited',
  created: 'Created',
  title: 'Title'
}

export function isLayoutMode(raw: string | null | undefined): raw is LayoutMode {
  return raw === 'three' || raw === 'two' || raw === 'focus'
}

/** Read a stored layout value. Returns null when nothing usable is stored. */
export function readStoredLayout(raw: string | null | undefined): LayoutMode | null {
  return isLayoutMode(raw) ? raw : null
}

export function isNoteSort(raw: string | null | undefined): raw is NoteSort {
  return raw === 'edited' || raw === 'created' || raw === 'title'
}

/** Default panel sizes (percent) per pane layout, before the user resizes. */
export const DEFAULT_PANEL_LAYOUTS: Record<PaneLayout, Record<string, number>> = {
  three: { sidebar: 20, editor: 60, right: 20 },
  two: { notes: 20, editor: 60, right: 20 }
}

function numericSizes(raw: unknown): Record<string, number> | null {
  if (raw == null || typeof raw !== 'object') return null
  const out: Record<string, number> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) out[key] = value
  }
  return out
}

/** The positive numeric entries of `raw`, restricted to `keys`. */
function pickSizes(raw: unknown, keys: readonly string[]): Record<string, number> {
  const sizes = numericSizes(raw) ?? {}
  const out: Record<string, number> = {}
  for (const key of keys) {
    const value = sizes[key]
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) out[key] = value
  }
  return out
}

/**
 * Read the stored panel sizes for the new layout. The old A/B/C storage keys
 * are no longer reused, so only the current `three`/`two` keys are honoured.
 * Missing keys fall back to the defaults; unknown keys are dropped.
 */
export function readStoredPanelLayouts(raw: unknown): Record<PaneLayout, Record<string, number>> {
  const obj = raw != null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return {
    three: { ...DEFAULT_PANEL_LAYOUTS.three, ...pickSizes(obj.three, ['sidebar', 'editor', 'right']) },
    two: { ...DEFAULT_PANEL_LAYOUTS.two, ...pickSizes(obj.two, ['notes', 'editor', 'right']) }
  }
}

/**
 * Normalize panel sizes to exactly the mounted panes: every key of `keys` gets
 * a positive share and the values always sum to 100, so the resizer never
 * leaves an empty column.
 */
export function normalizePanelSizes(
  sizes: Record<string, number> | null | undefined,
  keys: readonly string[]
): Record<string, number> {
  const out: Record<string, number> = {}
  let sum = 0
  for (const key of keys) {
    const value = sizes && Number.isFinite(sizes[key]) && sizes[key] > 0 ? sizes[key] : 0
    out[key] = value
    sum += value
  }
  if (sum <= 0) {
    const equal = 100 / keys.length
    for (const key of keys) out[key] = equal
    return out
  }
  // Percentages with two decimals: clean to store, exact enough for the resizer.
  for (const key of keys) out[key] = Math.round((out[key] / sum) * 100 * 100) / 100
  return out
}

export interface SortableNote {
  updatedAt: number
  /** Fractional-index order: the position the note was created at. */
  order: string
  name: string
  pinned: boolean
}

/**
 * Order the note list for the header sort control: pinned notes first, then
 * Edited (most recently edited first), Created (newest first, by fractional
 * order) or Title (A→Z, untitled notes sort last within their group).
 */
export function sortNotes<T extends SortableNote>(notes: T[], sort: NoteSort): T[] {
  const byEdited = (a: SortableNote, b: SortableNote) => b.updatedAt - a.updatedAt
  const byCreated = (a: SortableNote, b: SortableNote) => (a.order < b.order ? 1 : a.order > b.order ? -1 : 0)
  const byTitle = (a: SortableNote, b: SortableNote) => (a.name || 'Untitled').localeCompare(b.name || 'Untitled')
  const cmp = sort === 'edited' ? byEdited : sort === 'created' ? byCreated : byTitle
  const list = [...notes].sort(cmp)
  return [...list.filter((n) => n.pinned), ...list.filter((n) => !n.pinned)]
}
