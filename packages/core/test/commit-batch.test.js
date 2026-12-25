const test = require('brittle')
const tmp = require('test-tmp')
const Y = require('yjs')
const SpacesCore = require('../lib/core')
const Journal = require('../lib/journal')
const { MAX_NOTE_UPDATE } = require('../lib/constants')
const reader = require('../lib/reader')
const createDispatcher = require('../lib/dispatcher')
const { waitFor } = require('./helpers')

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function setup(t, options = {}) {
  const storageDir = await tmp(t)
  const core = new SpacesCore({
    storageDir,
    bootstrap: [],
    commitTiming: { idleMs: 10000, maxPendingMs: 30000 },
    ...options
  })
  await core.open()
  t.teardown(() => core.close())
  const space = await core.createSharedSpace('Batch')
  await space.syncReady
  space.journal.groupMs = 1
  const { folderId } = await core.folderCreate({ spaceId: space.id, name: 'F' })
  const { noteId } = await core.noteCreateText({ spaceId: space.id, folderId, name: 'N', text: 'start' })
  const params = { spaceId: space.id, noteId }
  const doc = await reader.loadNoteDoc(space.view, noteId)
  t.teardown(() => doc.destroy())
  const events = []
  const write = space.write.bind(space)
  space.write = async (type, payload, ...rest) => {
    const event = await write(type, payload, ...rest)
    events.push({ type, ...payload })
    return event
  }
  function delta(text) {
    const before = Y.encodeStateVector(doc)
    doc.getText('md').insert(doc.getText('md').length, text)
    return Buffer.from(Y.encodeStateAsUpdate(doc, before)).toString('base64')
  }
  const edit = (text) => core.noteUpdate({ ...params, update: delta(text) })
  return { core, space, params, doc, delta, edit, events, storageDir }
}

test('batch: continuous typing commits at most four times in ten scaled seconds', async (t) => {
  // 10:1 wall-clock scale: ten seconds of typing becomes one second; the
  // internal commitTiming option scales the production 1 s / 3 s deadlines.
  const { core, space, params, doc, edit, events } = await setup(t, {
    commitTiming: { idleMs: 100, maxPendingMs: 300 }
  })
  const end = Date.now() + 1000
  while (Date.now() < end) {
    await edit('x')
    await delay(15)
  }
  await core.notesClose(params)
  const commits = events.filter((e) => e.type === 'note.update')
  t.ok(commits.length > 1 && commits.length <= 4, 'continuous typing uses the max deadline, at most four commits')
  t.is((await core.noteGet(params)).body, doc.getText('md').toString(), 'durable text equals editor text')
  t.is(space.pendingNotes.size, 0)
  const reopened = new Journal({ dir: require('path').dirname(space.journal.file), name: space.localId })
  await space.journal.close()
  t.alike(await reopened.open(), [], 'committed journal entries are cleared')
  await reopened.close()
})

test('batch: a pause commits within the idle deadline, duplicate saves add no events', async (t) => {
  const { core, params, delta, events, space } = await setup(t, { commitTiming: { idleMs: 60, maxPendingMs: 10000 } })
  const update = delta(' pause')
  const start = Date.now()
  await core.noteUpdate({ ...params, update })
  t.is((await core.noteGet(params)).body, 'start', 'journal acknowledgement precedes durable commit')
  await waitFor(async () => (await core.noteGet(params)).body === 'start pause', 2000)
  t.ok(Date.now() - start < 500, 'idle commit is prompt')
  await core.noteUpdate({ ...params, update })
  t.is(events.filter((e) => e.type === 'note.update').length, 1, 'duplicate is a no-op')
  t.is(space.pendingNotes.size, 0)
})

test('batch: a duplicate RPC waits for the original journal acknowledgement', async (t) => {
  const { core, space, params, delta } = await setup(t)
  const update = delta(' once')
  const append = space.journal.append.bind(space.journal)
  const gate = Promise.withResolvers()
  space.journal.append = async (...args) => {
    await gate.promise
    return append(...args)
  }
  const receipts = []
  const send = () => core.noteUpdate({ ...params, update }).then((result) => receipts.push(result))
  const first = send()
  await waitFor(() => space.pendingNotes.get(params.noteId)?.edits.length === 1)
  const bytes = core.cache.size(params.spaceId, params.noteId)
  const retry = send()
  await waitFor(() => core.cache.size(params.spaceId, params.noteId) > bytes)
  await delay(0)
  t.is(receipts.length, 0, 'cache presence is not a save receipt')
  gate.resolve()
  await Promise.all([first, retry])
  t.is(receipts.length, 2)
  t.is(space.journal.stats.fsyncs, 1)
  t.is(space.journal._records.length, 1, 'one journal entry for both calls')
  await core.notesClose(params)
  t.is((await core.noteGet(params)).body, 'start once')
})

test('batch: a duplicate cannot acknowledge a failed journal and failed durable write', async (t) => {
  const { core, space, params, delta } = await setup(t)
  const update = delta(' recover')
  const write = space.write
  space.journal.append = async () => {
    throw new Error('journal full')
  }
  space.write = async () => {
    throw new Error('disk full')
  }
  const retry = () => core.noteUpdate({ ...params, update })
  await t.exception(retry(), /disk full/)
  await t.exception(retry(), /disk full/)
  t.is(space.pendingNotes.get(params.noteId).edits.length, 1)
  space.write = write
  await retry()
  t.is((await core.noteGet(params)).body, 'start recover')
  t.is(space.pendingNotes.size, 0)
})

test('batch: a dependent insert and deletion survive commit and restart before their predecessor', async (t) => {
  const { core, doc, params, delta, storageDir } = await setup(t)
  const first = delta('XY')
  const next = delta('Z')
  const before = Y.encodeStateVector(doc)
  doc.getText('md').delete(5, 1)
  const deletion = Buffer.from(Y.encodeStateAsUpdate(doc, before)).toString('base64')
  await core.noteUpdate({ ...params, update: deletion })
  await core.noteUpdate({ ...params, update: next })
  await core.close()
  const reopened = new SpacesCore({ storageDir, bootstrap: [] })
  await reopened.open()
  t.teardown(() => reopened.close())
  await reopened.noteUpdate({ ...params, update: first })
  await reopened.notesClose(params)
  t.is((await reopened.noteGet(params)).body, 'startYZ')
})

test('batch: large pastes survive a single commit even when their merged delta exceeds one event', async (t) => {
  const { core, space, params, delta, doc, storageDir } = await setup(t, {
    commitTiming: { idleMs: 30000, maxPendingMs: 60000, maxPendingBytes: 1024 * 1024 }
  })
  const dispatcher = createDispatcher(() => core, { mobile: true })
  const save = (update) => dispatcher.handle('notes.update', { ...params, update })
  const first = delta('x'.repeat(225 * 1024))
  t.ok(first.length > 256 * 1024, 'base64 expands a valid update past the bridge budget')
  const second = delta('y'.repeat(80 * 1024))
  t.ok((await save(first)).ok)
  t.ok((await save(second)).ok)
  t.is(space.journal._records.length, 2)
  const append = space.base.append.bind(space.base)
  const batches = []
  let blocked = true
  space.base.append = async (events) => {
    const edits = events.filter((event) => event.type === 'note.update')
    if (edits.length && blocked) throw new Error('write unavailable')
    if (edits.length) batches.push(edits)
    return append(events)
  }
  await t.exception(core.commitNote(space, params.noteId), /write unavailable/)
  t.is(space.journal._records.length, 2, 'both records survive a failed append')
  t.is((await core.noteGet(params)).body, 'start')
  blocked = false
  await core.commitNote(space, params.noteId)
  t.alike(
    batches.map((events) => events.length),
    [2],
    'both events are submitted together'
  )
  t.ok(batches[0].every((e) => Buffer.from(e.update, 'base64').length <= MAX_NOTE_UPDATE))
  t.is(space.journal._records.length, 0)
  const expected = doc.getText('md').toString()
  t.is((await core.noteGet(params)).body, expected)
  await core.close()
  const reopened = new SpacesCore({ storageDir, bootstrap: [] })
  await reopened.open()
  t.teardown(() => reopened.close())
  t.is((await reopened.noteGet(params)).body, expected)
})

test('batch: the editor RPC enforces the decoded event size, including base64 padding', async (t) => {
  const { core, space, params } = await setup(t)
  const d = createDispatcher(() => core)
  const save = (bytes) => d.handle('notes.update', { ...params, update: bytes.toString('base64') })
  function encoded(length) {
    const doc = new Y.Doc()
    doc.clientID = 12345 // keep the variable-length ID the same width
    doc.getText('md').insert(0, 'z'.repeat(length))
    const update = Buffer.from(Y.encodeStateAsUpdate(doc))
    doc.destroy()
    return update
  }
  const overhead = encoded(MAX_NOTE_UPDATE).length - MAX_NOTE_UPDATE
  const length = MAX_NOTE_UPDATE - overhead
  const valid = encoded(length)
  const large = encoded(length + 1)
  t.is(valid.length, MAX_NOTE_UPDATE)
  t.is(valid.toString('base64').length, large.toString('base64').length)
  t.is((await save(large)).error.code, 'INVALID_INPUT')
  t.is((await save(encoded(length + 3))).error.code, 'INVALID_INPUT')
  t.is(space.pendingNotes.size, 0)
  t.ok((await save(valid)).ok)
  await core.notesClose(params)
  t.is((await core.noteGet(params)).body.length, 5 + length)
})

test('batch: a committed note read includes the last journaled edit', async (t) => {
  const { core, params, edit, space } = await setup(t)
  await edit(' last sentence')
  const { handle: dispatch } = createDispatcher(() => core)
  t.is((await dispatch('notes.get', params)).result.body, 'start', 'ordinary reads stay committed-only')
  const saved = await dispatch('notes.get', { ...params, commitPending: true })
  t.is(saved.result.body, 'start last sentence', 'the mobile action can read across the commit boundary')
  t.is(space.pendingNotes.size, 0)
})

for (const trigger of ['note close', 'suspend', 'engine close', 'space close', 'size cap']) {
  test('batch: ' + trigger + ' commits pending edits', async (t) => {
    const ctx = await setup(
      t,
      trigger === 'size cap' ? { commitTiming: { idleMs: 10000, maxPendingMs: 30000, maxPendingBytes: 1 } } : {}
    )
    await ctx.edit(' saved')
    if (trigger === 'note close') await ctx.core.notesClose(ctx.params)
    if (trigger === 'suspend') {
      await ctx.core.suspend()
      await ctx.core.resume()
    }
    if (trigger === 'engine close' || trigger === 'space close') {
      if (trigger === 'space close') await ctx.space.close()
      await ctx.core.close()
      const reopened = new SpacesCore({ storageDir: ctx.storageDir, bootstrap: [] })
      await reopened.open()
      t.teardown(() => reopened.close())
      t.is((await reopened.noteGet(ctx.params)).body, 'start saved')
    } else {
      if (trigger === 'size cap') await waitFor(() => ctx.space.pendingNotes.size === 0)
      t.is((await ctx.core.noteGet(ctx.params)).body, 'start saved')
    }
    t.is(ctx.events.filter((e) => e.type === 'note.update').length, 1)
  })
}

test('batch: AI, text, version, restore and delete flush editor edits first', async (t) => {
  const { core, params, space, events } = await setup(t)
  async function pending() {
    const doc = await reader.loadNoteDoc(space.view, params.noteId)
    const before = Y.encodeStateVector(doc)
    doc.getText('md').insert(doc.getText('md').length, '+')
    await core.noteUpdate({ ...params, update: Buffer.from(Y.encodeStateAsUpdate(doc, before)).toString('base64') })
    doc.destroy()
  }
  await pending()
  await core.noteUpdateText({ ...params, text: 'text' })
  t.is((await core.noteGet(params)).body, 'text', 'text replace immediate')
  t.is(events.filter((e) => e.type === 'note.update').length, 2, 'pending committed before text replace')
  await pending()
  const aiDoc = await reader.loadNoteDoc(space.view, params.noteId)
  const vector = Y.encodeStateVector(aiDoc)
  aiDoc.getText('md').insert(0, 'AI ')
  await core.noteUpdate({
    ...params,
    author: 'ai',
    update: Buffer.from(Y.encodeStateAsUpdate(aiDoc, vector)).toString('base64')
  })
  aiDoc.destroy()
  t.is((await core.noteGet(params)).body, 'AI text+', 'AI immediate and pending retained')
  const ai = (await core.noteHistory(params)).find((v) => v.kind === 'ai')
  t.is(
    (await core.noteVersionGet({ ...params, versionId: ai.versionId })).text,
    'text+',
    'AI snapshot includes pending edits'
  )
  await pending()
  const version = await core.noteSaveVersion({ ...params, label: 'save' })
  t.is(
    (await core.noteVersionGet({ ...params, versionId: version.versionId })).text,
    'AI text++',
    'named version flushes pending'
  )
  await pending()
  const restored = await core.noteRestoreVersion({ ...params, versionId: version.versionId })
  t.is((await core.noteGet(params)).body, 'AI text++', 'restore immediate')
  t.is(
    (await core.noteVersionGet({ ...params, versionId: restored.backupVersionId })).text,
    'AI text+++',
    'restore backup includes pending'
  )
  await pending()
  await core.noteVersion({ ...params, text: reader.encodeVersionText('explicit'), label: 'explicit' })
  t.is((await core.noteGet(params)).body, 'AI text+++', 'explicit version flushes pending')
  await pending()
  await core.noteDelete(params)
  t.is((await core.noteGet(params)).body, 'AI text++++', 'delete flushes pending')
  t.is(space.pendingNotes.size, 0)
})

test('batch: a due commit starts the pending journal group and releases later edits', async (t) => {
  t.timeout(10000)
  const { core, space, params, edit } = await setup(t)
  space.journal.groupMs = 60000
  const first = edit(' first')
  await waitFor(() => space.journal._pending.length === 1)
  const committing = core.commitNote(space, params.noteId)
  const next = edit(' second')
  await Promise.all([first, committing])
  await waitFor(() => space.journal._pending.length === 1)
  t.is(space.journal.stats.fsyncs, 1, 'the next edit gets its own normal group deadline')
  t.is((await core.noteGet(params)).body, 'start first')
  await core.suspend()
  await next
  await core.resume()
  t.is((await core.noteGet(params)).body, 'start first second')
  t.is(space.pendingNotes.size, 0)
})

test('batch: a failed early journal sync waits for the durable fallback', async (t) => {
  t.timeout(10000)
  const { core, space, params, edit, events } = await setup(t)
  space.journal.groupMs = 60000
  const fs = require('fs')
  const original = fs.fsync
  const write = space.write
  const started = Promise.withResolvers()
  const gate = Promise.withResolvers()
  let saved = false
  space.write = async (type, ...args) => {
    if (type === 'note.update') {
      started.resolve()
      await gate.promise
    }
    return write(type, ...args)
  }
  const receipt = edit(' kept').then(() => {
    saved = true
  })
  await waitFor(() => space.journal._pending.length === 1)
  fs.fsync = (fd, done) => (fd === space.journal._fd ? done(new Error('sync failed')) : original(fd, done))
  try {
    const closing = core.notesClose(params)
    await started.promise
    t.is(saved, false)
    t.is(space.journalFailed, true)
    gate.resolve()
    await Promise.all([closing, receipt])
  } finally {
    gate.resolve()
    fs.fsync = original
  }
  t.is((await core.noteGet(params)).body, 'start kept')
  t.is(events.filter((e) => e.type === 'note.update').length, 1)
})

test('batch: journal failure permanently falls back to immediate commits', async (t) => {
  const { core, params, space, edit, events } = await setup(t)
  await edit(' pending')
  let attempts = 0
  space.journal.append = async () => {
    attempts++
    throw new Error('simulated I/O failure')
  }
  await edit(' fallback')
  t.is(
    (await core.noteGet(params)).body,
    'start pending fallback',
    'failed append commits earlier pending plus new edit'
  )
  await edit(' next')
  t.is((await core.noteGet(params)).body, 'start pending fallback next', 'later edits commit immediately too')
  t.is(attempts, 1, 'failed journal is never retried')
  t.is(events.filter((e) => e.type === 'note.update').length, 2)
})

test('batch: pending edits survive cache pressure without an open subscription', async (t) => {
  const { core, params, edit } = await setup(t)
  core.cache.maxEntries = 0
  await edit(' first')
  await edit(' second')
  await core.notesClose(params)
  t.is((await core.noteGet(params)).body, 'start first second', 'pending dependencies cannot be evicted')
})

test('batch: editor flushes, excerpts and snapshots never scan yu history', async (t) => {
  const { core, space, params, edit } = await setup(t)
  let scans = 0
  const stream = space.view.createReadStream.bind(space.view)
  space.view.createReadStream = (range) => {
    if (range && String(range.gte).startsWith('yu/')) scans++
    return stream(range)
  }
  await edit(' one')
  await edit(' two')
  await core.notesClose(params)
  t.is((await core.noteGet(params)).body, 'start one two')
  t.is(scans, 0, 'compacted view and cache avoid all yu range reads')
})

test('batch: membership reload waits for queued pending edits and preserves their dependencies', async (t) => {
  const { core, space, params, edit } = await setup(t)
  await edit(' first')
  await core.notesOpen(params)
  await core.notesOpen(params)
  let release
  const queued = core._queueNote(
    space.id,
    params.noteId,
    () =>
      new Promise((resolve) => {
        release = resolve
      })
  )
  await waitFor(() => release)
  let reload = false
  core.on('event', (name) => {
    if (name === 'note.reload') reload = true
  })
  space.emit('membership-change')
  await waitFor(() => !core.cache.has(space.id, params.noteId))
  t.is(reload, false, 'reload waits for the note queue')
  release()
  await queued
  await waitFor(() => reload)
  const { update } = await core.notesDiff({ ...params, stateVector: 'AA==' })
  const fresh = new Y.Doc()
  Y.applyUpdate(fresh, Buffer.from(update, 'base64'))
  t.is(fresh.getText('md').toString(), 'start first', 'reload state includes acknowledged uncommitted edits')
  fresh.destroy()
  t.is((await core.noteGet(params)).body, 'start', 'reload does not force a durable commit')
  t.is([...core.cache._pins.values()].find((pin) => pin.spaceId === space.id).count, 3, 'open and pending pins survive')
  await edit(' second')
  await core.notesClose(params)
  t.is((await core.noteGet(params)).body, 'start first second')
})

test('batch: closing a demoted editor retains its journal for later replay', async (t) => {
  const logs = []
  const { core, space, params, edit, storageDir } = await setup(t)
  core.log = (...args) => logs.push(args)
  await edit(' retained')
  const role = core._requireLiveEditor
  core._requireLiveEditor = async () => {
    throw new (require('../lib/errors').PeerNotesError)('NOT_WRITABLE', 'read only')
  }
  await core.close()
  core._requireLiveEditor = role
  const reopened = new SpacesCore({ storageDir, bootstrap: [] })
  await reopened.open()
  t.teardown(() => reopened.close())
  t.is((await reopened.noteGet(params)).body, 'start retained', 'closing read-only engine preserved saved edits')
  t.is(space.live, null)
  t.ok(logs.some((log) => log[0] === 'warn' && log[1] === 'note-commit-deferred' && log[2].code === 'NOT_WRITABLE'))
})

for (const trigger of ['suspend', 'engine close', 'space close']) {
  test('batch: ' + trigger + ' completes and flushes other notes after a failed commit', async (t) => {
    const logs = []
    const { core, space, params, edit, storageDir } = await setup(t)
    core.log = (...args) => logs.push(args)
    await edit(' deferred')
    const { noteId } = await core.noteCreateText({
      spaceId: space.id,
      folderId: (await core.noteGet(params)).folderId,
      name: 'Other',
      text: 'other'
    })
    const other = { spaceId: space.id, noteId }
    const doc = await reader.loadNoteDoc(space.view, noteId)
    const before = Y.encodeStateVector(doc)
    doc.getText('md').insert(5, ' saved')
    await core.noteUpdate({ ...other, update: Buffer.from(Y.encodeStateAsUpdate(doc, before)).toString('base64') })
    doc.destroy()
    const write = space.write
    space.write = async (type, payload, ...rest) => {
      if (type === 'note.update' && payload.noteId === params.noteId) throw new Error('private note content')
      return write(type, payload, ...rest)
    }
    if (trigger === 'suspend') {
      await core.suspend()
      t.is(core.suspended, true)
      t.is(space.journal._records.length, 1, 'only the failed note remains journalled')
      await core.resume()
      t.is((await core.noteGet(other)).body, 'other saved', 'later note committed despite earlier failure')
    } else if (trigger === 'space close') {
      await space.close()
      t.is(space.base, null)
      t.is(space.live, null)
    }
    await core.close()
    t.is(core.store, null, 'teardown completed')
    t.ok(logs.some((log) => log[0] === 'warn' && log[1] === 'note-commit-deferred' && log[2].code === 'INTERNAL'))
    t.absent(JSON.stringify(logs).includes('private note content'), 'commit warnings contain no note content')
    const reopened = new SpacesCore({ storageDir, bootstrap: [] })
    await reopened.open()
    t.teardown(() => reopened.close())
    t.is((await reopened.noteGet(params)).body, 'start deferred', 'failed edit replays from the journal')
    t.is((await reopened.noteGet(other)).body, 'other saved', 'later note was not skipped')
  })
}

test('batch: failed durable writes retain edits and journal, retry once on next trigger', async (t) => {
  const logs = []
  const { core, space, params, edit } = await setup(t)
  core.log = (...args) => logs.push(args)
  await core.notesOpen(params)
  await core.notesOpen(params)
  await edit(' retry')
  const write = space.write
  space.write = async (type, ...args) => {
    if (type === 'note.update') throw new Error('simulated write failure')
    return write(type, ...args)
  }
  t.alike(await core.notesClose(params), {})
  t.is(space.openNotes.get(params.noteId), 1, 'failed commit still decrements the open count')
  t.alike(await core.notesClose(params), {})
  t.absent(space.openNotes.has(params.noteId), 'last close removes the subscription')
  t.absent(space.live.openNotes.includes(params.noteId), 'live subscriptions are updated')
  t.is(
    [...core.cache._pins.values()].find((pin) => pin.spaceId === space.id).count,
    1,
    'only pending edits keep the cache pinned'
  )
  t.ok(logs.some((log) => log[0] === 'warn' && log[1] === 'note-commit-deferred' && log[2].code === 'INTERNAL'))
  t.is(space.pendingNotes.get(params.noteId).edits.length, 1, 'failed write requeued')
  t.is(space.journal._records.length, 1, 'journal retained')
  space.write = write
  await core.notesClose(params)
  t.is((await core.noteGet(params)).body, 'start retry')
  t.is(space.journal._records.length, 0)
})

test('batch: notesOpen and notesClose are harmless after live stops', async (t) => {
  const { core, space, params } = await setup(t)
  await core._stopLive(space)
  t.alike(await core.notesOpen(params), {})
  t.alike(await core.notesClose(params), {})
  t.is(space.openNotes.size, 0)
  t.is(core.cache._pins.size, 0)
})

test('batch: liveSync false retains one durable update per call and creates no channels or journal', async (t) => {
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [], liveSync: false })
  await core.open()
  t.teardown(() => core.close())
  const space = await core.createSharedSpace('Legacy')
  const { folderId } = await core.folderCreate({ spaceId: space.id, name: 'F' })
  const { noteId } = await core.noteCreateText({ spaceId: space.id, folderId, name: 'N', text: '' })
  const doc = new Y.Doc()
  for (let i = 0; i < 3; i++) {
    const before = Y.encodeStateVector(doc)
    doc.getText('md').insert(i, 'x')
    await core.noteUpdate({
      spaceId: space.id,
      noteId,
      update: Buffer.from(Y.encodeStateAsUpdate(doc, before)).toString('base64')
    })
    t.is((await core.noteGet({ spaceId: space.id, noteId })).body, 'x'.repeat(i + 1))
  }
  doc.destroy()
  t.absent(space.live)
  t.absent(space.journal)
})

// Regression for note storage growth: every commit rewrites the note's whole
// ys/ snapshot, so a big note edited in short bursts must commit less often.
// Timings are 50:1 scaled (idle 20 ms, max 60 ms); edits come every 30 ms,
// past the unscaled idle deadline, so the baseline commits every edit.
async function bigNoteGrowth(t, maxScale) {
  const ctx = await setup(t, { commitTiming: { idleMs: 20, maxPendingMs: 60, maxScale } })
  let seed = 1
  let big = ''
  while (big.length < 150000) {
    seed = (seed * 16807) % 2147483647
    big += String.fromCharCode(97 + (seed % 26))
  }
  await ctx.edit(big)
  await ctx.core.notesClose(ctx.params)
  const before = ctx.space.view.core.byteLength
  const commitsBefore = ctx.events.filter((e) => e.type === 'note.update').length
  for (let i = 0; i < 20; i++) {
    await ctx.edit('x')
    await delay(30)
  }
  await ctx.core.notesClose(ctx.params)
  t.is((await ctx.core.noteGet(ctx.params)).body, ctx.doc.getText('md').toString(), 'durable text equals editor text')
  return {
    growth: ctx.space.view.core.byteLength - before,
    commits: ctx.events.filter((e) => e.type === 'note.update').length - commitsBefore
  }
}

test('batch: a big note coalesces commits, so its view grows far less per edit burst', async (t) => {
  const baseline = await bigNoteGrowth(t, 1)
  const scaled = await bigNoteGrowth(t, 10)
  t.comment('baseline ' + JSON.stringify(baseline) + ', scaled ' + JSON.stringify(scaled))
  t.ok(baseline.commits >= 10, 'unscaled deadlines commit most edits on their own')
  t.ok(scaled.commits <= 4, 'scaled deadlines coalesce the burst')
  t.ok(scaled.growth * 4 < baseline.growth, 'view growth drops by more than 4x')
})
