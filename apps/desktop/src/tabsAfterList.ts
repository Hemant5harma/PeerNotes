// Pure helpers for how App.tsx keeps tabs in step with the notes list and
// with toast Undo actions (no React / DOM).

import { closeTab, spaceState, type TabsSnapshot } from './shell/tabs'

/**
 * Tabs after a notes.list for `spaceId`. `listed` is null when the list call
 * failed: tabs are kept as they are. After a successful list, only tabs for
 * notes missing from it are closed.
 */
export function tabsAfterList(prev: TabsSnapshot, spaceId: string, listed: { noteId: string }[] | null): TabsSnapshot {
  if (listed === null) return prev
  const ids = new Set(listed.map((n) => n.noteId))
  const state = spaceState(prev, spaceId)
  const kept = state.ids.filter((id) => ids.has(id))
  if (kept.length === state.ids.length) return prev
  const next = { ...prev }
  if (kept.length === 0) {
    delete next[spaceId]
  } else {
    next[spaceId] = {
      ids: kept,
      active: state.active && kept.includes(state.active) ? state.active : (kept[kept.length - 1] ?? null),
      preview: state.preview && kept.includes(state.preview) ? state.preview : null
    }
  }
  return next
}

/** Undo of "New note created": close only that note's tab, from the latest tabs. */
export function tabsAfterUndoCreate(prev: TabsSnapshot, spaceId: string, noteId: string): TabsSnapshot {
  return closeTab(prev, spaceId, noteId).snapshot
}

/** Wrap a toast Undo so a failure is reported instead of left unhandled. */
export function safeUndo(undo: () => Promise<void>, onError: (err: unknown) => void): () => Promise<void> {
  return async () => {
    try {
      await undo()
    } catch (err) {
      onError(err)
    }
  }
}
