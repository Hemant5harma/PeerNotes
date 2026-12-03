const test = require('brittle')
const tmp = require('test-tmp')
const createTestnet = require('hyperdht/testnet')
const b4a = require('b4a')
const Y = require('yjs')
const { deflateSync } = require('fflate/browser')
const SpacesCore = require('../lib/core')
const SearchIndex = require('../lib/search-index')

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

// A tiny compressed payload that inflates to 64 MiB (a valid-looking z:1 update).
function bombBase64(size = 64 * 1024 * 1024) {
  return b4a.toString(b4a.from(deflateSync(new Uint8Array(size))), 'base64')
}

test('note bomb: over-cap note and version fail alone; sibling, search, history keep working', async function (t) {
  t.timeout(180000)
  const tn = await createTestnet(3)
  const a = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await a.open()
  const b = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await b.open()
  t.teardown(() => tn.destroy())
  t.teardown(() => a.close())
  t.teardown(() => b.close())

  const bEvents = []
  b.on('event', (name, data) => {
    if (name === 'note.remoteUpdate') bEvents.push(data)
  })

  const shared = await a.createSharedSpace('Bomb')
  const spaceId = shared.id
  const invite = await a.createInvite({ spaceId, role: 'editor' })
  await b.joinSpace({ invite: invite.invite })
  await waitFor(() => {
    const s = b.spaces.get(spaceId)
    return s && s.writable
  })

  const { folderId } = await a.folderCreate({ spaceId, name: 'F', order: 'a0' })
  const bombNote = await a.noteCreate({
    spaceId,
    folderId,
    name: 'Bomb',
    order: 'a0',
    update: textToUpdate('harmless start')
  })
  const sibling = await a.noteCreate({
    spaceId,
    folderId,
    name: 'Sibling',
    order: 'a1',
    update: textToUpdate('zebracrossing text')
  })
  await waitFor(() => bEvents.some((e) => e.noteId === sibling.noteId))

  // A malicious editor appends a z:1 update under the 256 KiB compressed limit.
  const bomb = bombBase64()
  t.ok(b4a.from(bomb, 'base64').length < 262144, 'bomb is within the compressed limit')
  const space = a.spaces.get(spaceId)
  await space.write('note.update', { noteId: bombNote.noteId, update: bomb, z: 1 })
  // a version bomb (2 MiB compressed limit, inflates past 32 MiB)
  await space.write('note.version', {
    noteId: bombNote.noteId,
    label: 'big',
    text: bombBase64(40 * 1024 * 1024),
    author: 'user'
  })

  // opening the bombed note rejects with NOTE_TOO_LARGE
  await t.exception(a.noteGet({ spaceId, noteId: bombNote.noteId }), /size limit/)
  try {
    await a.noteGet({ spaceId, noteId: bombNote.noteId })
  } catch (err) {
    t.is(err.code, 'NOTE_TOO_LARGE')
  }

  // the sibling still opens, and search still finds it
  const sib = await a.noteGet({ spaceId, noteId: sibling.noteId })
  t.is(sib.body, 'zebracrossing text')
  const idx = new SearchIndex()
  await idx.build(space.view)
  t.alike(idx.search('zebracrossing'), [sibling.noteId], 'search finds the sibling')

  // version list works; reading the bombed version fails with NOTE_TOO_LARGE
  const history = await a.noteHistory({ spaceId, noteId: bombNote.noteId })
  const big = history.find((v) => v.label === 'big')
  t.ok(big, 'bombed version is listed')
  t.is(big.size, 0, 'size unknown for the over-cap version')
  try {
    await a.noteVersionGet({ spaceId, noteId: bombNote.noteId, versionId: big.versionId })
    t.fail('expected NOTE_TOO_LARGE')
  } catch (err) {
    t.is(err.code, 'NOTE_TOO_LARGE', 'version read rejected')
  }

  // B received the bomb but emitted no note.remoteUpdate for it. A later normal
  // update on the sibling arrives after it, proving the bomb was processed.
  const sibDoc = new Y.Doc()
  Y.applyUpdate(sibDoc, b4a.from(sib.ydoc, 'base64'))
  let delta = null
  sibDoc.on('update', (u) => {
    delta = b4a.toString(u, 'base64')
  })
  sibDoc.getText('md').insert(0, '>> ')
  const sentinel = bEvents.length
  await a.noteUpdate({ spaceId, noteId: sibling.noteId, update: delta })
  await waitFor(() => bEvents.length > sentinel)
  t.absent(
    bEvents.some((e) => e.noteId === bombNote.noteId && e.update.length > 4096),
    'no note.remoteUpdate for the bomb (only the small create delta may appear)'
  )
  await t.exception(b.noteGet({ spaceId, noteId: bombNote.noteId }), /size limit/)
})
