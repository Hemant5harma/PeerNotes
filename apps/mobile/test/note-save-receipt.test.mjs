import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createEditorRecovery, createRecoveryCheckpoint, editorRecoveryKey } from '../src/editor/recovery.ts'
import { createSaveQueue } from '../src/saveQueue.ts'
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

function recoveryFiles() {
  const memoryFile = () => ({
    data: undefined,
    writes: 0,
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
      this.writes++
      this.data = value
    }
  })
  return [memoryFile(), memoryFile()]
}

test('The recovery journal keeps unacknowledged edits through reopen and interrupted writes', () => {
  const files = recoveryFiles()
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

test('127 updates drain in two 267 ms rounds and stay in recovery until acknowledged', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 })
  const files = recoveryFiles()
  const journal = createEditorRecovery(files)
  const queue = createSaveQueue()
  const checkpoint = createRecoveryCheckpoint(() => {
    journal.write({ title: null, updates: queue.snapshot() })
    return true
  })
  const updates = Array.from({ length: 127 }, (_, i) => String(i))
  const sent = []
  const send = (update) => {
    sent.push(update)
    return new Promise((resolve) => setTimeout(resolve, 267))
  }
  const recovered = () => createEditorRecovery(files).read().updates

  queue.add(updates)
  checkpoint.schedule()
  const drain = (async () => {
    while (queue.hasPending()) await queue.sendRound(send, checkpoint.schedule)
  })()
  assert.deepEqual(sent, updates.slice(0, 64))
  t.mock.timers.tick(199)
  checkpoint.schedule()
  assert.deepEqual(recovered(), [])
  t.mock.timers.tick(1)
  assert.deepEqual(recovered(), updates)
  t.mock.timers.tick(67)
  for (let i = 0; i < 8; i++) await Promise.resolve()
  assert.deepEqual(sent, updates)
  assert.deepEqual(recovered(), updates, 'acknowledgements do not rewrite immediately')
  t.mock.timers.tick(200)
  assert.deepEqual(recovered(), updates.slice(64))
  t.mock.timers.tick(67)
  await drain
  assert.equal(Date.now(), 534)
  assert.equal(queue.hasUnsaved(), false)
  t.mock.timers.tick(200)
  assert.deepEqual(recovered(), [])
  assert.ok(files.every((file) => !file.exists))
})

test('Partial failure keeps every unacknowledged update ahead of newly queued edits', async () => {
  const queue = createSaveQueue()
  queue.add(['first', 'second', 'third', 'fourth'])
  const requests = new Map()
  const drain = queue.sendRound(
    (update) => new Promise((resolve, reject) => requests.set(update, { resolve, reject })),
    () => {}
  )
  const rejected = assert.rejects(drain, /first failed/)
  queue.add(['fifth'])
  requests.get('third').resolve()
  requests.get('first').reject(new Error('first failed'))
  await Promise.resolve()
  assert.deepEqual(queue.snapshot(), ['first', 'second', 'fourth', 'fifth'])
  requests.get('fourth').reject(new Error('fourth failed'))
  requests.get('second').resolve()
  await rejected
  assert.deepEqual(queue.snapshot(), ['first', 'fourth', 'fifth'])
  const retried = []
  await queue.sendRound(
    async (update) => retried.push(update),
    () => {}
  )
  assert.deepEqual(retried, ['first', 'fourth', 'fifth'])
  assert.deepEqual(queue.snapshot(), [])
})

test('Forced checkpoints write immediately and skip unchanged recovery', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const files = recoveryFiles()
  const journal = createEditorRecovery(files)
  const checkpoint = createRecoveryCheckpoint(() => {
    journal.write({ title: 'New title', updates: ['edit'] })
    return true
  })
  checkpoint.schedule()
  checkpoint.schedule()
  checkpoint.flush()
  assert.deepEqual(createEditorRecovery(files).read(), { title: 'New title', updates: ['edit'] })
  checkpoint.flush()
  checkpoint.schedule()
  t.mock.timers.tick(200)
  assert.equal(
    files.reduce((count, file) => count + file.writes, 0),
    1
  )

  const reopened = createEditorRecovery(files)
  reopened.read()
  reopened.write({ title: null, updates: ['new edit'] })
  journal.clearIfCurrent()
  assert.deepEqual(createEditorRecovery(files).read(), { title: null, updates: ['new edit'] })
  reopened.clearIfCurrent()
  assert.ok(files.every((file) => !file.exists))
})

test('Discarded updates stay discarded when an outstanding send fails', async () => {
  const queue = createSaveQueue()
  const rpc = Promise.withResolvers()
  queue.add(['discarded'])
  const sent = queue.sendRound(
    () => rpc.promise,
    () => {}
  )
  queue.add(['also discarded'])
  queue.discard()
  rpc.reject(new Error('send failed'))
  await assert.rejects(sent, /send failed/)
  assert.deepEqual(queue.snapshot(), [])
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
