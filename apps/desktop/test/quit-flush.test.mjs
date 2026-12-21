// What the renderer tells the main process on Quit, run against the real
// App.tsx save callbacks (no Electron). The main-process half is in startup.test.mjs.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { SaveQueue } from '../src/saveQueue.ts'

const app = fs.readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const between = (from, to) => {
  const start = app.indexOf(from)
  const end = app.indexOf(to, start)
  assert.ok(start >= 0 && end > start, `App.tsx still contains: ${from}`)
  return app.slice(start, end)
}
const callbacks = [
  between('  /** Before the title input leaves its note', '  const narrow ='),
  between('  const flushTitle = useCallback(', '  useEffect('),
  between('  const flush = useCallback(', '  flushEditorsRef.current = flush'),
  between('  /** Save everything for Quit', '  /**\n   * The single path for every tab change')
].join('\n')
const handler = between("      if (name === 'app.flush') {", '      // peernotes:// links from the OS')

function renderer({ rename = async () => {}, update = async () => {} } = {}) {
  let ack
  const acked = () => new Promise((resolve) => (ack = resolve))
  const ctx = {
    clearTimeout,
    useCallback: (fn) => fn,
    call: async (method, params) => {
      if (method === 'app.flushed') ack(params)
      if (method === 'notes.rename') return rename(params)
      if (method === 'notes.get') return { noteId: params.noteId, name: 'Old title', body: '' }
    },
    userMessage: (e) => e.message,
    setError() {},
    updateStatus() {},
    loadNotes: async () => [],
    setSelectedNote() {},
    setTitle: (title) => (ctx.titleRef.current = title),
    selectedFolderId: 'folder',
    editorRef: { current: null },
    spaceIdRef: { current: 'space' },
    noteIdRef: { current: 'note' },
    titleNoteIdRef: { current: 'note' },
    titleSpaceIdRef: { current: 'space' },
    titleDraftsRef: { current: null },
    flushSide: async () => {},
    renameElsewhere: (spaceId, noteId, name) => ctx.call('notes.rename', { spaceId, noteId, name }),
    hasUnsavedTitles: () => ctx.sideTitleUnsaved === true,
    titleRef: { current: 'Old title' },
    titleDirtyRef: { current: false },
    titleTimerRef: { current: null },
    bodyDirtyRef: { current: false },
    bodyFlushedRef: { current: false },
    lastRemoteBodyRef: { current: '' },
    pendingSavesRef: { current: new Set() },
    savingRef: { current: 0 },
    saveQueue: new SaveQueue({ send: (_space, _note, u) => update(u), merge: (list) => list.join('+') })
  }
  runInNewContext(
    stripTypeScriptTypes(
      `${callbacks}\nglobalThis.flushTitle = flushTitle\nglobalThis.onEvent = (name) => {\n${handler}\n}`
    ),
    ctx
  )
  return {
    ctx,
    typeTitle(title) {
      ctx.titleRef.current = title
      ctx.titleDirtyRef.current = true
    },
    quit() {
      const result = acked()
      ctx.onEvent('app.flush')
      return result
    }
  }
}
const reject = async () => {
  throw new Error('disk full')
}

test('Quit with everything saved reports nothing unsaved', async () => {
  const r = renderer()
  r.typeTitle('New title')
  void r.ctx.saveQueue.push('space', 'note', 'edit')
  assert.equal((await r.quit()).unsaved, false)
})

test('Quit reports a rejected body save until a retry succeeds', async () => {
  let fail = true
  const r = renderer({ update: () => (fail ? reject() : Promise.resolve()) })
  void r.ctx.saveQueue.push('space', 'other-note', 'edit')
  assert.equal((await r.quit()).unsaved, true)
  fail = false
  assert.equal((await r.quit()).unsaved, false)
})

test('Quit reports a rejected title save and keeps the typed title for the retry', async () => {
  let fail = true
  const names = []
  const r = renderer({
    rename: async ({ name }) => {
      if (fail) await reject()
      names.push(name)
    }
  })
  r.typeTitle('New title')
  // The body saves fine, which refreshes the open note from the backend.
  r.ctx.bodyFlushedRef.current = true
  assert.equal((await r.quit()).unsaved, true)
  await new Promise(setImmediate)
  fail = false
  assert.equal((await r.quit()).unsaved, false)
  assert.deepEqual(names, ['New title'])
})

test('Quit reports a title that only the right pane or an earlier note still holds', async () => {
  const r = renderer()
  r.ctx.sideTitleUnsaved = true
  assert.equal((await r.quit()).unsaved, true)
})

test('Quit waits for a title save that is already running', async () => {
  let release
  const gate = new Promise((resolve) => (release = resolve))
  const r = renderer({ rename: () => gate.then(reject) })
  r.typeTitle('New title')
  void r.ctx.flushTitle() // the window blur that opening the tray menu causes
  const answer = r.quit()
  release()
  assert.equal((await answer).unsaved, true)
})

test('Quit waits for a retry that another flush already started', async () => {
  const r = renderer({ update: () => new Promise((_, fail) => setTimeout(() => fail(new Error('disk full')), 5)) })
  void r.ctx.saveQueue.push('space', 'note', 'edit')
  void r.ctx.saveQueue.flush()
  assert.equal((await r.quit()).unsaved, true)
})
