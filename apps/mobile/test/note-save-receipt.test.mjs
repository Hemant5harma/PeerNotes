import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createEditorRecovery, editorRecoveryKey } from '../src/editor/recovery.ts'
import { noteSaveReceipt } from '../../../packages/shared/src/note-save-receipt.ts'

const editor = readFileSync(new URL('../src/screens/Editor.tsx', import.meta.url), 'utf8')
const android = readFileSync(new URL('../plugins/with-share-and-shortcuts.js', import.meta.url), 'utf8')

test('Android holds navigation for uploads and escapes picked file names', () => {
  assert.match(editor, /uploadsRef\.current > 0/)
  assert.match(editor, /upload in progress/i)
  assert.match(editor, /\$\{escapeLinkLabel\(name\)\}/)
})

test('Android reopens journaled edits and checks a background flush acknowledgement', () => {
  assert.match(editor, /recoveryJournal\.read\(\)/)
  assert.match(editor, /reloadPendingRef\.current = recovery\.updates/)
  assert.match(editor, /if \(!\(await flushRef\.current\(\)\)\)/)
})

test('The recovery journal keeps unacknowledged edits through reopen and interrupted writes', () => {
  const memoryFile = () => ({
    data: undefined,
    get exists() {
      return this.data !== undefined
    },
    textSync() {
      return this.data
    },
    create() {
      this.data = ''
    },
    delete() {
      this.data = undefined
    },
    write(value) {
      this.data = value
    }
  })
  const files = [memoryFile(), memoryFile()]
  const first = createEditorRecovery(files)
  first.write({ title: 'Recovered title', updates: ['first', 'second'] })
  files[0].write('{')
  const reopened = createEditorRecovery(files)
  assert.deepEqual(reopened.read(), { title: 'Recovered title', updates: ['first', 'second'] })
  reopened.write({ title: null, updates: ['second'] })
  assert.deepEqual(createEditorRecovery(files).read(), { title: null, updates: ['second'] })
  reopened.write({ title: null, updates: [] })
  assert.ok(files.every((file) => !file.exists))
  assert.notEqual(editorRecoveryKey('space.one', 'note'), editorRecoveryKey('space', 'one.note'))
})

test('Android times out a missing reload reply, cancels preparation and drains edits', () => {
  assert.match(editor, /setTimeout\(\(\) => finish\(false\), FLUSH_ACK_TIMEOUT_MS\)/)
  assert.match(editor, /reloadingRef\.current = false[\s\S]*name: 'cancelReload'[\s\S]*void sendPending\(\)/)
  assert.match(editor, /if \(reloadErrorRef\.current !== null\) void reloadNote\(\)/)
})

test('Hardware Escape on the focused Android Find field closes Find', () => {
  assert.match(android, /KEYCODE_ESCAPE/)
  assert.match(android, /currentFocus\?\.getTag[^\n]*"pn-note-find"/)
  assert.match(editor, /nativeID="pn-note-find"/)
  assert.match(editor, /DeviceEventEmitter\.addListener\('pnFindEscape', closeFind\)/)
})

test('Only compact Android Details hides the underlying editor from TalkBack', () => {
  assert.match(editor, /const hideEditor = menuVisible \|\| \(sheetOpen && detailsWidth === 0\)/)
  assert.match(editor, /importantForAccessibility=\{hideEditor \? 'no-hide-descendants' : 'auto'\}/)
})

test('Android receipt delays Saving and makes a failed save actionable', () => {
  assert.equal(noteSaveReceipt('dirty', false, 'offline').saveLabel, 'Unsaved changes')
  assert.equal(noteSaveReceipt('saving', false, 'offline').saveLabel, 'Unsaved changes')
  assert.equal(noteSaveReceipt('clean', false, 'synced').syncLabel, 'Synced')
  assert.equal(noteSaveReceipt('dirty', false, 'synced').syncLabel, 'Not synced yet')
  assert.equal(noteSaveReceipt('dirty', false, 'offline').syncLabel, 'Offline')
  assert.deepEqual(noteSaveReceipt('saving', true, 'offline'), {
    state: 'saving',
    saveLabel: 'Saving…',
    syncLabel: null
  })
  assert.deepEqual(noteSaveReceipt('error', false, 'synced'), {
    state: 'error',
    saveLabel: "Couldn't save · Retry",
    syncLabel: null
  })
})
