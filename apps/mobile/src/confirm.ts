// Shared mobile confirmation helpers.
//
// Every note delete on mobile goes through here, so the "Confirm before
// deleting notes" setting is honoured in one place. Folders and spaces always
// confirm (spaces use confirmLeaveSpace / DeleteSpaceModal, which ignore the setting).

import { Alert } from 'react-native'
import { getSetting } from './settings'

/**
 * Confirm (or skip) a note delete, then run `onConfirm`.
 * When "Confirm before deleting notes" is off, `onConfirm` runs immediately,
 * unless `alwaysConfirm` is set. Screens that cannot offer Undo (the editor and
 * "About this note") pass it, because the setting assumes an Undo bar follows.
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
export function confirmLinkNote(kind: 'new' | 'today', onOk: () => void): void {
  const [title, button] = kind === 'new' ? ['Create a new note?', 'Create'] : ['Open today’s note?', 'Open']
  Alert.alert(title, 'A link opened PeerNotes and asked for this.', [
    { text: 'Cancel', style: 'cancel' },
    { text: button, onPress: onOk }
  ])
}
