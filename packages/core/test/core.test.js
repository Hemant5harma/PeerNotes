const test = require('brittle')
const tmp = require('test-tmp')
const b4a = require('b4a')
const Y = require('yjs')
const SpacesCore = require('../lib/core')

function yjsUpdate(text) {
  const doc = new Y.Doc()
  doc.getText('md').insert(0, text)
  return b4a.toString(Y.encodeStateAsUpdate(doc), 'base64')
}

test('spaces core: personal space, folder, note body, close + reopen', async function (t) {
  t.timeout(60000)
  const dir = await tmp(t)

  const core = new SpacesCore({ storageDir: dir, bootstrap: [] })
  await core.open()

  const personal = await core.ensurePersonalSpace()
  t.ok(personal.id, 'personal space created')
  const spaceId = personal.id

  const { folderId } = await core.folderCreate({ spaceId, name: 'Work', order: 'a0' })
  const { noteId } = await core.noteCreate({
    spaceId,
    folderId,
    name: 'Ideas',
    order: 'a0',
    update: yjsUpdate('Hello from PeerNotes')
  })

  const note = await core.noteGet({ spaceId, noteId })
  t.is(note.body, 'Hello from PeerNotes')
  t.is(note.folderId, folderId)
  t.is(note.name, 'Ideas')

  const list = await core.listSpaces()
  t.is(list.length, 1)
  t.is(list[0].kind, 'personal')
  t.ok(list[0].person.length === 64, 'person id is 64 hex')

  const notes = await core.notesList({ spaceId, folderId })
  t.is(notes.length, 1)

  await core.close()

  // reopen and verify persistence + identity stability
  const core2 = new SpacesCore({ storageDir: dir, bootstrap: [] })
  await core2.open()
  t.teardown(() => core2.close())

  t.is(core2.personId, core.personId, 'person identity stable across reopen')

  const personal2 = await core2.ensurePersonalSpace()
  t.is(personal2.id, spaceId, 'same personal space id')

  const note2 = await core2.noteGet({ spaceId, noteId })
  t.is(note2.body, 'Hello from PeerNotes', 'note body persisted')

  await core2.close()
})

test('spaces core: second note update appends (merge on read)', async function (t) {
  t.timeout(60000)
  const dir = await tmp(t)
  const core = new SpacesCore({ storageDir: dir, bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())

  const personal = await core.ensurePersonalSpace()
  const spaceId = personal.id
  const { folderId } = await core.folderCreate({ spaceId, name: 'F', order: 'a0' })

  // Same Y.Doc across both updates, so the CRDT merges cleanly.
  const doc = new Y.Doc()
  doc.getText('md').insert(0, 'Hello')
  const u1 = b4a.toString(Y.encodeStateAsUpdate(doc), 'base64')
  const { noteId } = await core.noteCreate({ spaceId, folderId, name: 'N', order: 'a0', update: u1 })

  doc.getText('md').insert(5, ' world')
  const u2 = b4a.toString(Y.encodeStateAsUpdate(doc), 'base64')
  await core.noteUpdate({ spaceId, noteId, update: u2 })
  await core.notesClose({ spaceId, noteId })

  const note = await core.noteGet({ spaceId, noteId })
  t.is(note.body, 'Hello world')
})

test('spaces core: draft cleanup checks committed text even with an empty live cache', async function (t) {
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const space = await core.ensurePersonalSpace({ seed: false })
  const spaceId = space.id
  const { folderId } = await core.folderCreate({ spaceId, name: 'Notes' })
  const { noteId } = await core.noteCreateText({ spaceId, folderId, name: 'Untitled', text: '' })
  const params = { spaceId, noteId }
  t.is(await core.cache.text(spaceId, noteId), '')

  const deletions = []
  const write = space.write.bind(space)
  space.write = async (...args) => {
    const event = await write(...args)
    if (event?.type === 'note.delete') deletions.push(event)
    return event
  }

  // Update the committed view without touching the live cache, as replication can do.
  await space.write('note.update', { noteId, update: yjsUpdate(' ') })
  t.is(await core.cache.text(spaceId, noteId), '', 'the cached body is still empty')
  t.alike(await core.noteDelete(params, true), { deleted: false })
  t.is((await core.noteGet(params)).body, ' ', 'even whitespace from an edit keeps the draft')
  t.is((await core.noteGet(params)).deleted, false)
  t.is(deletions.length, 0, 'a refusal appends no deletion event')

  const empty = await core.noteCreateText({ spaceId, folderId, name: 'Untitled', text: '' })
  t.alike(await core.noteDelete({ spaceId, ...empty }, true), { deleted: true })
  t.is(deletions.length, 1)
  t.alike(Object.keys(deletions[0]).sort(), ['id', 'noteId', 'sp', 'ts', 'type', 'v', 'writer'])
  t.is(deletions[0].v, 2, 'cleanup writes an ordinary v2 note.delete')
  await space.write('note.update', { noteId: empty.noteId, update: yjsUpdate('Late peer text') })
  t.is((await core.noteGet({ spaceId, ...empty })).deleted, true, 'a late update leaves the note in Trash')
  await core.noteRestore({ spaceId, ...empty })
  const restored = await core.noteGet({ spaceId, ...empty })
  t.is(restored.deleted, false, 'cleanup is restorable from Trash')
  t.is(restored.body, 'Late peer text', 'restoring recovers the late edit')
})
