// Pure helpers for the Home list (mobile redesign 8b): build the FlatList
// data for the Pinned / Recent sections — "pinned on top, then recent".
// No React or native imports, so it is unit-tested directly
// (test/home-list.test.mjs, npm script test:home).

/** The note fields the sectioning needs (subset of NoteSummary). */
export type HomeListNote = {
  noteId: string
  pinned: boolean
  deleted: boolean
  updatedAt: number
}

/** A "Pinned" / "Recent" section header row in the Home list. */
export type HomeSectionItem = {
  kind: 'section'
  key: string
  title: string
}

/** A note row in the Home list. */
export type HomeNoteItem<N extends HomeListNote> = {
  kind: 'note'
  key: string
  note: N
}

export type HomeListItem<N extends HomeListNote> = HomeSectionItem | HomeNoteItem<N>

function byUpdatedDesc<N extends HomeListNote>(a: N, b: N): number {
  return b.updatedAt - a.updatedAt
}

/**
 * Split a space's notes into the Home list: a "Pinned" section (only when the
 * space has pinned notes) followed by a "Recent" section with every other
 * note, each sorted by last updated, newest first. Deleted notes are skipped
 * and nothing is truncated — Home lists all notes of the space.
 */
export function buildHomeList<N extends HomeListNote>(notes: readonly N[]): Array<HomeListItem<N>> {
  const alive = notes.filter((n) => !n.deleted)
  const pinned = alive.filter((n) => n.pinned).sort(byUpdatedDesc)
  const recent = alive.filter((n) => !n.pinned).sort(byUpdatedDesc)

  const items: Array<HomeListItem<N>> = []
  if (pinned.length > 0) {
    items.push({ kind: 'section', key: 'section-pinned', title: 'Pinned' })
    for (const note of pinned) items.push({ kind: 'note', key: note.noteId, note })
  }
  if (recent.length > 0) {
    items.push({ kind: 'section', key: 'section-recent', title: 'Recent' })
    for (const note of recent) items.push({ kind: 'note', key: note.noteId, note })
  }
  return items
}
