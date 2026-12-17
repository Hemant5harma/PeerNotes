// Shared mobile confirmation helpers.
//
// Every note delete on mobile goes through here, so the "Confirm before
// deleting notes" setting is honoured in one place. Folders and spaces always
// confirm (spaces use confirmLeaveSpace / DeleteSpaceModal, which ignore the setting).

import { Alert } from 'react-native'
import { call } from './api'
import { clearKeptPlace, loadKeptPlace } from './keptPlace'
import { userMessage } from './labels'
import { getSetting } from './settings'

export const NOTE_DELETE_UNDO_MS = 10000

type DeletedNote = { noteId: string; name?: string; folderId?: string }
type NoteUndo = { spaceId: string; notes: DeletedNote[]; expiresAt: number }

let noteUndo: NoteUndo | null = null
let noteUndoTimer: ReturnType<typeof setTimeout> | undefined
let undoSession = 0
const undoListeners = new Set<(entry: NoteUndo | null) => void>()

export function subscribeNoteUndo(listener: (entry: NoteUndo | null) => void): () => void {
  undoListeners.add(listener)
  listener(noteUndo)
  return () => {
    undoListeners.delete(listener)
  }
}

function setNoteUndo(entry: NoteUndo | null): void {
  clearTimeout(noteUndoTimer)
  noteUndo = entry
  noteUndoTimer = entry
    ? setTimeout(() => {
        if (noteUndo === entry) setNoteUndo(null)
      }, NOTE_DELETE_UNDO_MS)
    : undefined
  for (const listener of undoListeners) listener(entry)
}

export function clearNoteUndo(): void {
  undoSession++
  setNoteUndo(null)
}

export function noteUndoForSpace(spaceId: string): (notes: DeletedNote[]) => void {
  const session = undoSession
  return (notes) => {
    if (session === undoSession && notes.length > 0) {
      setNoteUndo({ spaceId, notes, expiresAt: Date.now() + NOTE_DELETE_UNDO_MS })
    }
  }
}

export async function undoNoteDelete(entry: NoteUndo): Promise<void> {
  if (noteUndo !== entry) return
  setNoteUndo(null)
  if (Date.now() >= entry.expiresAt) return
  const { spaceId, notes } = entry
  const session = undoSession
  const errorTitle = notes.length === 1 ? 'Couldn’t restore the note' : 'Couldn’t restore the selected notes'
  try {
    const folders = notes.some((note) => note.folderId)
      ? await call<{ folderId: string; deleted: boolean }[]>('folders.list', { spaceId })
      : []
    if (session !== undoSession) return
    const liveFolders = new Set(folders.filter((folder) => !folder.deleted).map((folder) => folder.folderId))
    const restorable = notes.filter((note) => !note.folderId || liveFolders.has(note.folderId))
    const results = await Promise.allSettled(restorable.map(({ noteId }) => call('notes.restore', { spaceId, noteId })))
    if (session !== undoSession) return
    const failed = results.find((result) => result.status === 'rejected')
    if (failed) {
      Alert.alert(errorTitle, userMessage(failed.reason))
      return
    }
    if (restorable.length !== notes.length) {
      Alert.alert(errorTitle, 'The original folder is gone.')
      return
    }
    // The engine can accept a write that the space later rejects.
    const restored = await call<{ noteId: string; deleted: boolean }[]>('notes.list', { spaceId })
    const visible = new Set(restored.filter((note) => !note.deleted).map((note) => note.noteId))
    if (session === undoSession && notes.some((note) => !visible.has(note.noteId))) {
      Alert.alert(errorTitle, 'The note couldn’t be restored in this space.')
    }
  } catch (error) {
    if (session === undoSession) Alert.alert(errorTitle, userMessage(error))
  }
}

export async function deleteNoteAndClearPlace(spaceId: string, noteId: string): Promise<void> {
  await call('notes.delete', { spaceId, noteId })
  await loadKeptPlace()
  clearKeptPlace(spaceId, noteId)
}

export async function deleteEmptyDraftAndClearPlace(spaceId: string, noteId: string): Promise<boolean> {
  const { deleted } = await call<{ deleted: boolean }>('notes.deleteEmpty', { spaceId, noteId })
  if (deleted) {
    await loadKeptPlace()
    clearKeptPlace(spaceId, noteId)
  }
  return deleted
}

/**
 * Confirm (or skip) a note delete, then run `onConfirm`.
 * When "Confirm before deleting notes" is off, `onConfirm` runs immediately,
 * unless `alwaysConfirm` is set. The editor always confirms because it leaves
 * the note after deletion.
 */
export function confirmDeleteNote(name: string, onConfirm: () => void, alwaysConfirm = false): void {
  if (!alwaysConfirm && getSetting<boolean>('notes.confirmDelete') === false) {
    onConfirm()
    return
  }
  Alert.alert('Delete note', `Delete “${name}”?`, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Delete', style: 'destructive', onPress: onConfirm }
  ])
}

export function requestNoteDelete({
  spaceId,
  note,
  beforeDelete,
  onDeleted,
  onDeleteFailed
}: {
  spaceId: string
  note: DeletedNote
  beforeDelete?: () => Promise<boolean>
  onDeleted: () => void
  onDeleteFailed?: () => void
}): void {
  const session = undoSession
  const offerUndo = noteUndoForSpace(spaceId)
  confirmDeleteNote(
    note.name || 'Untitled',
    () => {
      void (async () => {
        try {
          if (session !== undoSession) return
          if (beforeDelete && !(await beforeDelete())) return
          if (session !== undoSession) return
          await deleteNoteAndClearPlace(spaceId, note.noteId)
        } catch (e) {
          if (session !== undoSession) return
          onDeleteFailed?.()
          Alert.alert('Couldn’t delete the note', userMessage(e))
          return
        }
        if (session !== undoSession) return
        offerUndo([note])
        onDeleted()
      })()
    },
    beforeDelete !== undefined
  )
}

/**
 * Confirm leaving a space, then run `onConfirm`. Always asks, regardless of the
 * note-delete setting. Deleting a space for everyone uses the typed-name
 * DeleteSpaceModal instead.
 */
export function confirmLeaveSpace(spaceName: string, onConfirm: () => void): void {
  Alert.alert('Leave space', `This removes "${spaceName}" from this device. This cannot be undone.`, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Leave', style: 'destructive', onPress: onConfirm }
  ])
}

/**
 * Confirm saving text that arrived from outside the app (a peernotes://share
 * deep link) before creating a folder or note.
 */
export function confirmShareText(preview: string, space: string, folder: string, shared: boolean): Promise<boolean> {
  const title = `Save to ${space} › ${folder}?`
  const message = shared ? `Everyone in ${space} can read it.\n\n${preview}` : preview
  return new Promise((resolve) => {
    Alert.alert(
      title,
      message,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Save', onPress: () => resolve(true) }
      ],
      { cancelable: true, onDismiss: () => resolve(false) }
    )
  })
}

/**
 * Confirm a peernotes://new or peernotes://today link. `onOk` runs only when the
 * user agrees; cancelling creates nothing.
 */
export function confirmLinkNote(kind: 'new' | 'today'): Promise<boolean> {
  const [title, button] = kind === 'new' ? ['Create a new note?', 'Create'] : ['Open today’s note?', 'Open']
  return new Promise((resolve) => {
    Alert.alert(
      title,
      'A link opened PeerNotes and asked for this.',
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: button, onPress: () => resolve(true) }
      ],
      { cancelable: true, onDismiss: () => resolve(false) }
    )
  })
}
