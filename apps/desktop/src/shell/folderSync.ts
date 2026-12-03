// Folder-follow logic for the desktop shell (pure, no React / DOM).
//
// The note list is filtered by the selected folder. Separately, the selected
// folder follows the active tab's note when the *active tab changes* (tab
// switch, tab cycle, tab close, space switch). It must NOT follow when the
// person simply picks a folder while a note from another folder is open —
// that was a past bug.

export interface FolderSyncInput {
  /** The active note id on the previous render (ref). */
  prevActiveNoteId: string | null
  /** The active note id now. */
  activeNoteId: string | null
  /** The folder of the active note, or null when unknown. */
  activeNoteFolderId: string | null
  /** The folder currently selected in the sidebar. */
  selectedFolderId: string | null
}

/**
 * Return the folder the selection should move to, or `null` to leave it alone.
 *
 * A folder switch is only warranted when the active tab *changed* and its note
 * lives in a folder different from the one selected. When the active tab is
 * unchanged (for example, the person just picked a folder) the selection is
 * left alone.
 */
export function folderSyncTarget(input: FolderSyncInput): string | null {
  if (input.activeNoteId === null) return null
  if (input.activeNoteId === input.prevActiveNoteId) return null
  if (input.activeNoteFolderId === null) return null
  if (input.activeNoteFolderId === input.selectedFolderId) return null
  return input.activeNoteFolderId
}
