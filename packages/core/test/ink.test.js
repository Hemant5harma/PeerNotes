const test = require('brittle')
const tmp = require('test-tmp')
const Y = require('yjs')
const { HEADER, inkDelta } = require('../lib/ink')
const { restoreNoteText, toBackupMarkdown } = require('../lib/backup/markdown')
const SpacesCore = require('../lib/core')
const createDispatcher = require('../lib/dispatcher')
const { testnet, waitFor } = require('./helpers')
const reader = require('../lib/reader')

const line = (id) =>
  JSON.stringify({
    kind: 'draw',
    id,
    page: 'first',
    points: [60, 40, 20, 100, 80, 90],
    marker: false,
    width: 4,
    color: 0
  })
test('ink: independent offline marks converge at complete record boundaries, including duplicate delivery', (t) => {
  const initial = new Y.Doc()
  initial.getText('md').insert(0, HEADER)
  const peers = [new Y.Doc(), new Y.Doc()]
  const updates = peers.map((doc, index) => {
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(initial))
    return [0, 1].map((n) => {
      const update = Buffer.from(inkDelta(doc, line(String(index * 2 + n))), 'base64')
      Y.applyUpdate(doc, update)
      return update
    })
  })
  for (const doc of peers) {
    for (const update of updates.flat().reverse()) Y.applyUpdate(doc, update)
    const body = doc.getText('md').toString()
    t.ok(body.startsWith(HEADER))
    t.alike(
      body
        .slice(HEADER.length)
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l).id)
        .sort(),
      ['0', '1', '2', '3']
    )
  }
  t.is(peers[0].getText('md').toString(), peers[1].getText('md').toString())
})
test('ink: Android RPC, draft protection, live and committed peer updates, version restore', async (t) => {
  t.timeout(120000)
  const tn = await testnet(t)
  const make = async () => {
    const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
    await core.open()
    t.teardown(() => core.close())
    return core
  }
  const a = await make(),
    b = await make()
  const space = await a.createSharedSpace('Ink')
  const spaceId = space.id
  const { invite } = await a.createInvite({ spaceId, role: 'editor' })
  await b.joinSpace({ invite })
  await waitFor(async () => {
    const other = b.spaces.get(spaceId)
    return other && (await reader.getDevice(other.view, other.myWriter))
  })
  const { folderId } = await a.folderCreate({ spaceId, name: 'Work' })
  const dispatch = createDispatcher(() => a, { mobile: true })
  const { result } = await dispatch.handle('notes.inkCreate', { spaceId, folderId, name: 'Garden' })
  const params = { spaceId, noteId: result.noteId }
  await waitFor(() => reader.getNote(b.spaces.get(spaceId).view, result.noteId))
  await a.notesOpen(params)
  await b.notesOpen(params)
  await waitFor(() => [...space.live.channels].some((c) => c.notes.has(result.noteId)))
  t.alike(await a.noteDelete(params, true), { deleted: false })
  t.is((await a.noteGet(params)).excerpt, 'Handwritten note')
  const send = (l) => dispatch.handle('notes.inkAppend', { ...params, line: l })
  const { result: mobileNote } = await dispatch.handle('notes.get', params)
  t.is(mobileNote.body, HEADER)
  t.absent(mobileNote.ydoc)
  t.ok(mobileNote.inkCursor)
  const previews = []
  b.on('event', (name, data) => {
    if (name === 'ink.preview') previews.push(data)
  })
  const preview = () => dispatch.handle('notes.inkPreview', { ...params, line: line('a') })
  t.alike((await preview()).result, { sent: 0 }, 'ordinary open notes do not request previews')
  const viewer = { ...params, inkPreview: true }
  await b.notesOpen(viewer)
  await waitFor(() => space.live.canPreview(params.noteId))
  const syncs = space.journal.stats.fsyncs
  t.alike((await preview()).result, { sent: 1 })
  await waitFor(() => previews.length === 1)
  t.is(previews[0].line, line('a'))
  t.is((await b.inkRead(params)).body, HEADER)
  // Observe without consuming the Android reader's incremental cursor.
  t.is(await a.cache.text(spaceId, params.noteId), HEADER)
  t.is(space.journal.stats.fsyncs, syncs)
  t.absent(space.pendingNotes.has(params.noteId))
  await b.notesClose(viewer)
  await waitFor(() => !space.live.canPreview(params.noteId))
  t.alike((await preview()).result, { sent: 0 }, 'closing just the viewer stops previews')
  t.absent((await send('bad')).ok)
  t.absent((await send(line('a') + '\nbad')).ok)
  t.absent((await send('x'.repeat(48001))).ok)
  t.ok((await send(line('a'))).ok)
  const incremental = await a.inkRead({ ...params, cursor: mobileNote.inkCursor })
  t.ok(incremental.append)
  t.is(incremental.body, line('a') + '\n')
  await waitFor(async () => (await b.inkRead(params)).body.includes(line('a')))
  await a.notesClose(params)
  const snapshot = await a.noteSaveVersion({ ...params, label: 'First' })
  t.ok((await send(line('b') + '\n' + line('c'))).ok)
  await a.commitNote(space, result.noteId)
  await waitFor(async () => (await b.noteGet(params)).body.includes(line('b')))
  await b.notesClose(params)
  const committed = await b.noteGet(params)
  t.is(
    restoreNoteText(toBackupMarkdown(committed)).text,
    HEADER + [line('a'), line('b'), line('c'), ''].join('\n'),
    'backup preserves every complete action'
  )
  t.absent((await dispatch.handle('notes.updateText', { ...params, text: 'replace' })).ok)
  await a.noteRestoreVersion({ ...params, versionId: snapshot.versionId })
  t.absent((await a.inkRead({ ...params, cursor: incremental.cursor })).append, 'restore invalidates the cursor')
  t.is((await a.noteGet(params)).body, HEADER + line('a') + '\n')
  t.ok((await send(line('d'))).ok)
  t.is(
    (await a.inkRead(params)).body,
    HEADER + line('a') + '\n' + line('d') + '\n',
    'an edit after restore keeps only the restored marks'
  )
})

test('ink: overlapping Android saves remain ordered through a forced journal flush and restart', async (t) => {
  t.timeout(90000)
  const storageDir = await tmp(t)
  const core = new SpacesCore({
    storageDir,
    bootstrap: [],
    commitTiming: { idleMs: 60000, maxPendingMs: 60000 }
  })
  await core.open()
  t.teardown(() => core.close())
  const space = await core.ensurePersonalSpace({ seed: false })
  const spaceId = space.id
  const { folderId } = await core.folderCreate({ spaceId, name: 'Paper' })
  const { noteId } = await core.inkCreate({ spaceId, folderId, name: 'Sketch' })
  const params = { spaceId, noteId }
  await core.notesOpen(params)
  const { cursor } = await core.inkRead(params)
  // Keep all three requests in flight until closing the note starts the group.
  space.journal.groupMs = 60000
  const dispatch = createDispatcher(() => core, { mobile: true })
  const actions = [line('one'), line('two') + '\n' + line('three'), line('four')]
  const tail = actions.join('\n') + '\n'
  const receipts = []
  const saves = actions.map(async (action) => {
    const reply = await dispatch.handle('notes.inkAppend', { ...params, line: action })
    receipts.push(reply.ok)
  })
  await waitFor(() => space.pendingNotes.get(noteId)?.edits.length === actions.length)
  const live = await core.inkRead({ ...params, cursor })
  t.ok(live.append)
  t.is(live.body, tail, 'the live cursor sees every complete record before the journal flush')
  t.is(receipts.length, 0, 'live updates do not acknowledge a save')
  await core.notesClose(params)
  await Promise.all(saves)
  t.alike(receipts, [true, true, true])
  t.is(space.journal.stats.fsyncs, 1)
  t.is((await core.noteGet(params)).body, HEADER + tail)
  await core.close()

  const reopened = new SpacesCore({ storageDir, bootstrap: [] })
  await reopened.open()
  t.teardown(() => reopened.close())
  t.is((await reopened.inkRead(params)).body, HEADER + tail, 'restart preserves the exact record sequence')
})

test('ink: edits survive reopening storage without the live channel', async (t) => {
  t.timeout(90000)
  const storageDir = await tmp(t)
  const open = async () => {
    const core = new SpacesCore({ storageDir, bootstrap: [], liveSync: false })
    await core.open()
    return core
  }
  const a = await open()
  const { id: spaceId } = await a.ensurePersonalSpace({ seed: false })
  const { folderId } = await a.folderCreate({ spaceId, name: 'Paper' })
  const { noteId } = await a.inkCreate({ spaceId, folderId, name: 'Plans' })
  const params = { spaceId, noteId }
  await a.noteUpdate(params, line('offline'))
  await a.close()
  const b = await open()
  t.teardown(() => b.close())
  t.is((await b.inkRead(params)).body, HEADER + line('offline') + '\n')
})
