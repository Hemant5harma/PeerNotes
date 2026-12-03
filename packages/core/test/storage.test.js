const test = require('brittle')
const tmp = require('test-tmp')
const b4a = require('b4a')
const Y = require('yjs')
const SpacesCore = require('../lib/core')
const { storageStats } = require('../lib/storage')
const { seedFixture } = require('./helpers/fixture')
const { PeerNotesError } = require('../lib/errors')

// Must mirror lib/storage.js.
const NOTE_OVERHEAD = 512
const VERSION_OVERHEAD = 256

function yjsUpdate(text) {
  const doc = new Y.Doc()
  doc.getText('md').insert(0, text)
  return b4a.toString(Y.encodeStateAsUpdate(doc), 'base64')
}

test('storageStats: counts, bytes and estimate for a small space', async function (t) {
  t.timeout(120000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())

  const personal = await core.ensurePersonalSpace({ seed: false })
  const spaceId = personal.id

  const folderIds = []
  for (let i = 0; i < 5; i++) {
    const { folderId } = await core.folderCreate({ spaceId, name: 'Folder ' + i, order: 'a' + i })
    folderIds.push(folderId)
  }

  // 21 notes, the last one is deleted so the filters are exercised.
  const bodies = []
  const noteIds = []
  for (let i = 0; i < 21; i++) {
    const body = '# Note ' + i + '\n\nbody ' + i + ' with some words to search'
    bodies.push(body)
    const { noteId } = await core.noteCreate({
      spaceId,
      folderId: folderIds[i % folderIds.length],
      name: 'Note ' + i,
      order: 'a' + i,
      update: yjsUpdate(body)
    })
    noteIds.push(noteId)
  }
  await core.noteDelete({ spaceId, noteId: noteIds[20] })

  // 3 saved versions across two live notes.
  const snap = b4a.toString(b4a.from('version snapshot'), 'base64')
  await core.noteVersion({ spaceId, noteId: noteIds[0], label: 'v1', text: snap, author: 'user' })
  await core.noteVersion({ spaceId, noteId: noteIds[0], label: 'v2', text: snap, author: 'user' })
  await core.noteVersion({ spaceId, noteId: noteIds[1], label: 'v1', text: snap, author: 'user' })

  // 3 live attachments (10 + 20 + 30 bytes) + one deleted 999-byte one.
  const sizes = [10, 20, 30]
  for (let i = 0; i < sizes.length; i++) {
    const data = b4a.toString(b4a.alloc(sizes[i], 65 + i), 'base64')
    const put = await core.attachmentPut({ spaceId, name: 'file-' + i + '.bin', mime: 'text/plain', data })
    t.is(put.alreadyStored, false)
  }
  const dead = await core.attachmentPut({
    spaceId,
    name: 'dead.bin',
    mime: 'text/plain',
    data: b4a.toString(b4a.alloc(999, 9), 'base64')
  })
  await core.attachmentDelete({ spaceId, hash: dead.hash })

  const stats = await storageStats(core, spaceId)
  t.is(stats.spaceId, spaceId)
  t.is(stats.name, 'Personal')
  t.is(stats.kind, 'personal')
  t.is(stats.notes, 20, 'non-deleted notes only')
  t.is(stats.folders, 5)
  t.is(stats.history, 23, 'saved versions summed (3 named + one create snapshot per live note)')
  t.is(stats.attachments, 3, 'non-deleted attachments only')
  t.is(stats.attachmentBytes, 60, 'sum of live attachment sizes')

  let bodyBytes = 0
  for (let i = 0; i < 20; i++) bodyBytes += b4a.byteLength(bodies[i])
  const expected = bodyBytes + 60 + 20 * NOTE_OVERHEAD + 23 * VERSION_OVERHEAD
  t.is(stats.estimatedBytes, expected, 'bodies + attachment bytes + per-note/version overhead')
  t.ok(stats.estimatedBytes > 0)
})

test('storageStats: missing space throws NOT_FOUND', async function (t) {
  t.timeout(120000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  await core.ensurePersonalSpace()

  let threw = null
  try {
    await storageStats(core, '0'.repeat(64))
  } catch (err) {
    threw = err
  }
  t.ok(threw instanceof PeerNotesError, 'throws PeerNotesError')
  t.is(threw && threw.code, 'NOT_FOUND')
})

test('seedFixture: notes across a nested folder tree', async function (t) {
  t.timeout(240000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())

  const personal = await core.ensurePersonalSpace({ seed: false })
  const spaceId = personal.id

  const r = await seedFixture(core, spaceId, { notes: 200, folders: 20 })
  t.is(r.notes, 200)
  t.is(r.folders, 20)
  t.ok(typeof r.elapsedMs === 'number' && r.elapsedMs >= 0, 'elapsedMs reported')
  t.comment('seedFixture elapsed: ' + r.elapsedMs + 'ms')

  const notes = await core.notesList({ spaceId })
  t.is(notes.length, 200, 'space lists 200 notes')

  const folders = await core.foldersList({ spaceId })
  t.is(folders.length, 20)

  // Notes are spread across every folder (round-robin).
  t.is(new Set(notes.map((n) => n.folderId)).size, 20, 'notes spread across all folders')

  // Tree is nested up to 3 levels: depth 0 roots, 1 mid, 2 leaves.
  const byId = new Map(folders.map((f) => [f.folderId, f]))
  let maxDepth = 0
  for (const f of folders) {
    let depth = 0
    let cur = f
    const seen = new Set()
    while (cur.parentId !== null && cur.parentId !== undefined) {
      if (seen.has(cur.folderId)) break
      seen.add(cur.folderId)
      const parent = byId.get(cur.parentId)
      if (!parent) break
      cur = parent
      depth++
    }
    if (depth > maxDepth) maxDepth = depth
  }
  t.is(maxDepth, 2, 'three levels of nesting')

  // One body round-trips through the fixture's Yjs updates.
  const n0 = notes.find((n) => n.name === 'Note 0')
  t.ok(n0, 'Note 0 exists')
  const got = await core.noteGet({ spaceId, noteId: n0.noteId })
  t.is(got.body, '# Note 0\n\nbody 0 with some words to search')
})
