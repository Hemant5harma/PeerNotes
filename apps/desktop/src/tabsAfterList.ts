// Pure helpers for how App.tsx keeps tabs in step with the notes list and
// with toast Undo actions (no React / DOM).

import { closeTab, pruneSpace, type TabsSnapshot } from './shell/tabs'

/**
 * Tabs after a notes.list for `spaceId`. `listed` is null when the list call
 * failed: tabs are kept as they are. After a successful list, only tabs for
 * notes missing from it are closed.
 */
export function tabsAfterList(prev: TabsSnapshot, spaceId: string, listed: { noteId: string }[] | null): TabsSnapshot {
  if (listed === null) return prev
  return pruneSpace(prev, spaceId, new Set(listed.map((note) => note.noteId)))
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
