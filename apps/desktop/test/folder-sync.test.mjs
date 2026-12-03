import './folder-tree.test.mjs'
import './folder-loaders.test.mjs'
import './folder-keyboard.test.mjs'
import assert from 'node:assert/strict'
import { folderSyncTarget } from '../src/shell/folderSync.ts'

// The regression for fix-folder-notes-filter: picking folder B while a note from
// folder A is open in the active tab must leave the selection on B (no reset).

// Active tab unchanged → do not fight a folder pick.
{
  const target = folderSyncTarget({
    prevActiveNoteId: 'note-a',
    activeNoteId: 'note-a',
    activeNoteFolderId: 'folder-a',
    selectedFolderId: 'folder-b'
  })
  assert.equal(target, null)
}

// Active tab changed to a note in a different folder → follow it.
{
  const target = folderSyncTarget({
    prevActiveNoteId: 'note-a',
    activeNoteId: 'note-b',
    activeNoteFolderId: 'folder-b',
    selectedFolderId: 'folder-a'
  })
  assert.equal(target, 'folder-b')
}

// Active tab changed but the note is already in the selected folder → no-op.
{
  const target = folderSyncTarget({
    prevActiveNoteId: 'note-a',
    activeNoteId: 'note-b',
    activeNoteFolderId: 'folder-a',
    selectedFolderId: 'folder-a'
  })
  assert.equal(target, null)
}

// No active tab → no-op.
{
  const target = folderSyncTarget({
    prevActiveNoteId: 'note-a',
    activeNoteId: null,
    activeNoteFolderId: null,
    selectedFolderId: 'folder-b'
  })
  assert.equal(target, null)
}

// Active note's folder is unknown (notes still loading) → no-op.
{
  const target = folderSyncTarget({
    prevActiveNoteId: null,
    activeNoteId: 'note-a',
    activeNoteFolderId: null,
    selectedFolderId: 'folder-b'
  })
  assert.equal(target, null)
}

// First run with no previous tab: a real tab opening follows its folder.
{
  const target = folderSyncTarget({
    prevActiveNoteId: null,
    activeNoteId: 'note-a',
    activeNoteFolderId: 'folder-a',
    selectedFolderId: null
  })
  assert.equal(target, 'folder-a')
}

// Startup / space switch: notes not loaded yet gives an unknown folder (no-op);
// the same active tab then syncs once the folder is known, because the caller
// only advances prevActiveNoteId after the note was found.
{
  const loading = folderSyncTarget({
    prevActiveNoteId: null,
    activeNoteId: 'note-a',
    activeNoteFolderId: null,
    selectedFolderId: 'root'
  })
  assert.equal(loading, null)
  const loaded = folderSyncTarget({
    prevActiveNoteId: null,
    activeNoteId: 'note-a',
    activeNoteFolderId: 'folder-a',
    selectedFolderId: 'root'
  })
  assert.equal(loaded, 'folder-a')
}

// Space switch to a space whose active note id differs from the last space's.
{
  const target = folderSyncTarget({
    prevActiveNoteId: 'note-in-old-space',
    activeNoteId: 'note-in-new-space',
    activeNoteFolderId: 'new-folder',
    selectedFolderId: 'new-root'
  })
  assert.equal(target, 'new-folder')
}

console.log('PASS folder-sync.test.mjs')
