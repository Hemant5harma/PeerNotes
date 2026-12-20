// Shared UI types for the desktop shell. Pure types only — no DOM.

export type SaveStatus = 'clean' | 'dirty' | 'saving' | 'error'

export type EditorMode = 'live' | 'source' | 'reading'

/** What is being dragged in the sidebar/note-list drag-and-drop. */
export type DragPayload = { kind: 'note' | 'tab'; noteId: string } | { kind: 'folder'; folderId: string } | null

/** Where a drag is currently hovering (highlighted drop target). */
export type DropTarget = { kind: 'folder'; folderId: string } | { kind: 'root' } | null
