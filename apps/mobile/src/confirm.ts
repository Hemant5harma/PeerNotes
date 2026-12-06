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

export const NOTE_DELETE_UNDO_MS = 5000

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
  note: { noteId: string; name?: string }
  beforeDelete?: () => Promise<boolean>
  onDeleted: () => void
  onDeleteFailed?: () => void
}): void {
  confirmDeleteNote(
    note.name || 'Untitled',
    () => {
      void (async () => {
        try {
          if (beforeDelete && !(await beforeDelete())) return
          await deleteNoteAndClearPlace(spaceId, note.noteId)
        } catch (e) {
          onDeleteFailed?.()
          Alert.alert('Couldn’t delete the note', userMessage(e))
          return
        }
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
 * deep link) before any note is created. `onSave` runs only when the user taps
 * Save; cancelling creates nothing. The message shows the start of the text.
 */
export function confirmShareText(preview: string, onSave: () => void): void {
  Alert.alert('Save shared text?', preview, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Save', onPress: onSave }
  ])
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
