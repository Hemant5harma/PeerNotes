const test = require('brittle')
const tmp = require('test-tmp')
const createTestnet = require('hyperdht/testnet')
const b4a = require('b4a')
const Y = require('yjs')
const SpacesCore = require('../lib/core')
const createDispatcher = require('../lib/dispatcher')

async function waitFor(fn, ms = 60000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (await fn()) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error('waitFor timeout')
}

function textToUpdate(text) {
  const doc = new Y.Doc()
  doc.getText('md').insert(0, text)
  return b4a.toString(Y.encodeStateAsUpdate(doc), 'base64')
}

async function pair(t) {
  const tn = await createTestnet(3)
  const a = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await a.open()
  const b = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await b.open()
  t.teardown(() => tn.destroy())
  t.teardown(() => a.close())
  t.teardown(() => b.close())

  const shared = await a.createSharedSpace('Suspend')
  const spaceId = shared.id
  const invite = await a.createInvite({ spaceId, role: 'editor' })
  await b.joinSpace({ invite: invite.invite })
  await waitFor(() => {
    const s = b.spaces.get(spaceId)
    return s && s.writable
  })
  return { a, b, spaceId }
}

test('suspend/resume: idempotent, safe before open and after close', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })

  // before open: no-ops, never throw
  await core.suspend()
  await core.resume()
  t.is(core.suspended, false, 'not suspended before open')

  await core.open()
  await core.ensurePersonalSpace()

  await core.suspend()
  await core.suspend()
  t.is(core.suspended, true, 'suspended')
  await core.resume()
  await core.resume()
  t.is(core.suspended, false, 'resumed')

  // local writes still work after resume
  const personal = await core.ensurePersonalSpace()
  const { folderId } = await core.folderCreate({ spaceId: personal.id, name: 'F', order: 'a0' })
  t.ok(folderId, 'write after resume')

  await core.close()
  await core.suspend()
  await core.resume()
  t.is(core.suspended, false, 'no-ops after close')
})

test('suspend/resume: suspend requested during open is applied once open completes', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  const opening = core.open()
  await core.suspend()
  await opening
  await waitFor(() => core.suspended, 10000)
  t.is(core.suspended, true, 'pending suspend applied')
  await core.resume()
  t.is(core.suspended, false)
  await core.close()
})

test('suspend/resume: RPCs app.suspend / app.resume', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const d = createDispatcher(() => (core.opened ? core : null))
  t.alike(await d.handle('app.suspend', {}), { ok: true, result: {} })
  t.is(core.suspended, true)
  t.alike(await d.handle('app.resume', {}), { ok: true, result: {} })
  t.is(core.suspended, false)
})

test('suspend/resume: edit made on A while B is suspended arrives after resume', async function (t) {
  t.timeout(180000)
  const { a, b, spaceId } = await pair(t)

  const { folderId } = await a.folderCreate({ spaceId, name: 'Work', order: 'a0' })
  const first = await a.noteCreate({ spaceId, folderId, name: 'one', order: 'a0', update: textToUpdate('before') })
  await waitFor(async () => (await b.notesList({ spaceId })).some((n) => n.noteId === first.noteId))

  await b.suspend()
  t.is(b.suspended, true, 'B suspended')

  const second = await a.noteCreate({
    spaceId,
    folderId,
    name: 'two',
    order: 'a1',
    update: textToUpdate('while suspended')
  })
  await new Promise((resolve) => setTimeout(resolve, 2000))
  t.absent(
    (await b.notesList({ spaceId })).some((n) => n.noteId === second.noteId),
    'not delivered while suspended'
  )

  await b.resume()
  t.is(b.suspended, false, 'B resumed')

  await waitFor(async () => (await b.notesList({ spaceId })).some((n) => n.noteId === second.noteId), 90000)
  const note = await b.noteGet({ spaceId, noteId: second.noteId })
  t.is(note.body, 'while suspended', 'edit arrived after resume')
})
