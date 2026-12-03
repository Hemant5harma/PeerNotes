const test = require('brittle')
const tmp = require('test-tmp')
const createTestnet = require('hyperdht/testnet')
const b4a = require('b4a')
const Y = require('yjs')
const SpacesCore = require('../lib/core')

async function waitFor(fn, ms = 60000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (await fn()) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('waitFor timeout')
}

function textToUpdate(text) {
  const doc = new Y.Doc()
  doc.getText('md').insert(0, text)
  return b4a.toString(Y.encodeStateAsUpdate(doc), 'base64')
}

test('notes.get returns ydoc; noteUpdateText applies a minimal diff', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const personal = await core.ensurePersonalSpace()
  const spaceId = personal.id
  const { folderId } = await core.folderCreate({ spaceId, name: 'F', order: 'a0' })
  const { noteId } = await core.noteCreateText({ spaceId, folderId, name: 'N', order: 'a0', text: 'hello world' })

  const n1 = await core.noteGet({ spaceId, noteId })
  t.is(n1.body, 'hello world')
  const d1 = new Y.Doc()
  Y.applyUpdate(d1, b4a.from(n1.ydoc, 'base64'))
  t.is(d1.getText('md').toString(), 'hello world', 'ydoc decodes to body')

  // A concurrent edit made elsewhere on the same base must survive a later text replace.
  const other = new Y.Doc()
  Y.applyUpdate(other, b4a.from(n1.ydoc, 'base64'))
  other.getText('md').insert(0, '>> ')
  const otherDelta = Y.encodeStateAsUpdate(other, Y.encodeStateVector(d1))

  await core.noteUpdateText({ spaceId, noteId, text: 'hello brave world' })
  await core.noteUpdate({ spaceId, noteId, update: b4a.toString(otherDelta, 'base64') })
  await core.notesClose({ spaceId, noteId })
  const n2 = await core.noteGet({ spaceId, noteId })
  t.is(n2.body, '>> hello brave world', 'diff merges with concurrent edit, no duplication')

  await core.noteUpdateText({ spaceId, noteId, text: '>> hello brave world' }) // no-op
  await core.noteUpdateText({ spaceId, noteId, text: 'brave 😀 new' })
  t.is((await core.noteGet({ spaceId, noteId })).body, 'brave 😀 new', 'full replace incl. emoji')
})

test('note.remoteUpdate: emitted for remote note updates only', async function (t) {
  t.timeout(180000)
  const tn = await createTestnet(3)
  const a = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await a.open()
  const b = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await b.open()
  t.teardown(() => tn.destroy())
  t.teardown(() => a.close())
  t.teardown(() => b.close())

  const aEvents = []
  const bEvents = []
  a.on('event', (name, data) => {
    if (name === 'note.remoteUpdate') aEvents.push(data)
  })
  b.on('event', (name, data) => {
    if (name === 'note.remoteUpdate') bEvents.push(data)
  })

  const shared = await a.createSharedSpace('Remote')
  const spaceId = shared.id
  const invite = await a.createInvite({ spaceId, role: 'editor' })
  await b.joinSpace({ invite: invite.invite })
  await waitFor(() => {
    const s = b.spaces.get(spaceId)
    return s && s.writable
  })

  const { folderId } = await a.folderCreate({ spaceId, name: 'F', order: 'a0' })
  const { noteId } = await a.noteCreate({ spaceId, folderId, name: 'N', order: 'a0', update: textToUpdate('first') })
  await waitFor(() => bEvents.some((e) => e.noteId === noteId))
  // The event is sent while B applies the write, a moment before B can read the new note.
  await waitFor(async () => (await b.noteGet({ spaceId, noteId }).catch(() => null)) !== null)
  const bFirst = await b.noteGet({ spaceId, noteId })
  t.is(bFirst.body, 'first')

  // A appends text; B must get a delta that applies on top of B's earlier ydoc.
  const aDoc = new Y.Doc()
  Y.applyUpdate(aDoc, b4a.from((await a.noteGet({ spaceId, noteId })).ydoc, 'base64'))
  let delta = null
  aDoc.on('update', (u) => {
    delta = b4a.toString(u, 'base64')
  })
  aDoc.getText('md').insert(5, ' second')
  const before = bEvents.length
  await a.noteUpdate({ spaceId, noteId, update: delta })
  await waitFor(() => bEvents.length > before)

  const ev = bEvents[bEvents.length - 1]
  t.is(ev.spaceId, spaceId)
  t.is(ev.noteId, noteId)
  const copy = new Y.Doc()
  Y.applyUpdate(copy, b4a.from(bFirst.ydoc, 'base64'))
  Y.applyUpdate(copy, b4a.from(ev.update, 'base64'))
  t.is(copy.getText('md').toString(), 'first second', 'event delta applied to earlier ydoc yields A text')

  // Local writes never emit.
  t.is(aEvents.length, 0, 'A (writer) emitted nothing for its own writes')
  const bCount = bEvents.length
  await b.noteUpdateText({ spaceId, noteId, text: 'first second third' })
  await waitFor(async () => (await a.noteGet({ spaceId, noteId })).body === 'first second third')
  t.is(bEvents.length, bCount, 'B emitted nothing for its own write')
  t.ok(aEvents.length >= 1, 'A got event for B write')
})
