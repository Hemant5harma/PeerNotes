import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createEditorRecovery, createRecoveryCheckpoint, editorRecoveryKey } from '../src/editor/recovery.ts'
import { createSaveQueue } from '../src/saveQueue.ts'
import { noteSaveReceipt, noteSyncState } from '../../../packages/shared/src/note-save-receipt.ts'
import { compile, read } from './component-harness.mjs'

const editor = readFileSync(new URL('../src/screens/Editor.tsx', import.meta.url), 'utf8')
const android = readFileSync(new URL('../plugins/with-share-and-shortcuts.js', import.meta.url), 'utf8')
const labels = {}
new Function('require', 'exports', compile(read('../src/labels.ts')))(
  () => ({ ApiError: class extends Error {} }),
  labels
)

test('Android holds navigation for uploads and escapes picked file names', () => {
  assert.match(editor, /uploadsRef\.current > 0/)
  assert.match(editor, /Still adding to this note/)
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

test('The local receipt delays Saving and makes a failed save actionable', () => {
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

test('Android tells a one-device space, an offline device, and unreachable devices apart', () => {
  const { saveLabels, syncLabel, syncText } = labels
  assert.equal(saveLabels.saved, 'Saved here')
  assert.equal(syncLabel(noteSyncState({ state: 'solo', saveRevision: 0 }, 'clean', 1)).short, 'Only on this device')
  assert.equal(syncLabel(noteSyncState({ state: 'offline', saveRevision: 0 }, 'clean', 1)).short, 'Offline')
  assert.equal(
    syncText({ state: 'offline' }),
    "You're offline. You can keep writing. Notes sync when you're back online."
  )
  assert.equal(syncLabel('no-peers', 'personal').short, 'Waiting for your other devices')
  assert.equal(syncLabel('no-peers', 'shared').short, 'Waiting for other devices')
  assert.match(syncText({ state: 'no-peers' }), /both devices at the same time.*always-on server/)
})

test('Android only shows Up to date for a clean note with a sample started after the save acknowledgement', () => {
  const { syncLabel, syncText } = labels
  const sample = { state: 'up-to-date', saveRevision: 3 }
  assert.equal(noteSyncState(null, 'clean', 3), null)
  assert.equal(noteSyncState(sample, 'dirty', 3), 'syncing')
  assert.equal(noteSyncState(sample, 'saving', 3), 'syncing')
  assert.equal(noteSyncState(sample, 'clean', 4), 'syncing')
  const state = noteSyncState({ ...sample, saveRevision: 4 }, 'clean', 4)
  assert.equal(syncLabel(state).short, 'Up to date')
  assert.equal(
    syncText({ state, peers: [{ displayName: 'Sam', deviceLabel: 'Laptop', upToDate: true }] }),
    'Up to date with Laptop.'
  )
  assert.match(
    editor,
    /const revision = saveRevisionRef\.current\s+try \{\s+const spaces = await call<SyncStatus\[\]>\('sync.status'\)/
  )
  assert.match(editor, /await call\('notes\.rename'.*\)\s+acknowledgeSave\(\)/)
  assert.match(editor, /call\('notes\.update'.*\),\s+\(\) => \{\s+acknowledgeSave\(\)/)
})

test('Android coalesces permission checks and polls sync only in the foreground', () => {
  assert.match(editor, /spaceTimer\.current === null[\s\S]*?void refreshSpace\(\)\s+\}, SPACE_REFRESH_MS\)/)
  assert.match(
    editor,
    /clearTimeout\(spaceContentTimer.current\)[\s\S]*?void sendTitles\(\)[\s\S]*?SPACE_CONTENT_IDLE_MS/
  )
  assert.match(editor, /AppState\.currentState === 'active'/)
  assert.match(editor, /stopPolling\(\)\s+if \(!isActive\(\)\) return[\s\S]*?setInterval/)
  assert.match(editor, /useBackendEvent\('versions.changed', scheduleSync\)/)
})

test('Android Library keeps the reading route and flushes its position before leaving', () => {
  assert.match(editor, /proposeLeave\(\(\) => nav\.push\('home', \{ openLibrary: true, returnToNote: true \}\)\)/)
  assert.match(editor, /if \(position\) setEditorPosition\(route, spaceId, noteId, position\)/)
  assert.match(editor, /const routePosition = getEditorPosition\(spaceId, noteId, route\)/)
})

test('Repeated WebView messages skip unchanged editor state', () => {
  assert.match(editor, /if \(statusRef\.current !== next\) \{\s+statusRef\.current = next\s+setStatus\(/)
  assert.match(editor, /if \(errRef\.current !== next\) \{\s+errRef\.current = next\s+setErrorMsg\(next\)/)
  assert.match(
    editor,
    /if \(JSON\.stringify\(contextRef\.current\) !== JSON\.stringify\(next\)\) \{[\s\S]*?setContext\(next\)/
  )
  assert.match(
    editor,
    /hasText === true && !draftHasTextRef\.current\) \{\s+draftHasTextRef\.current = true\s+setDraftHasText\(true\)/
  )
})
