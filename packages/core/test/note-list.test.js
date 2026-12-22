const test = require('brittle')
const tmp = require('test-tmp')
const SpacesCore = require('../lib/core')
const reader = require('../lib/reader')
const K = require('../lib/keys')
const { testnet, waitFor } = require('./helpers')

// What listNotes must return, read from the view without its cache.
async function scan(view) {
  const live = new Set((await reader.effectiveFolders(view)).map((f) => f.folderId))
  const out = []
  for await (const { value } of view.createReadStream(K.prefixRange('note/'))) {
    out.push({ ...value, deleted: value.deleted || !live.has(value.folderId) })
  }
  return out
}

test('note list: after a change only the changed notes are read', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const space = await core.ensurePersonalSpace({ seed: false })
  const { view, id: spaceId } = space
  const { folderId } = await core.folderCreate({ spaceId, name: 'Notes' })
  const { folderId: other } = await core.folderCreate({ spaceId, name: 'Other' })
  const ids = []
  for (let i = 0; i < 5; i++) ids.push((await core.noteCreate({ spaceId, folderId, name: 'Note ' + i })).noteId)
  t.alike(await reader.listNotes(view), await scan(view))

  let scans = 0
  let changed = 0
  const { createReadStream, createDiffStream } = view
  view.createReadStream = function (range, ...rest) {
    if (range.gte === 'note/') scans++
    return createReadStream.call(this, range, ...rest)
  }
  view.createDiffStream = async function* (...args) {
    for await (const entry of createDiffStream.apply(this, args)) {
      changed++
      yield entry
    }
  }
  const check = async (reads, message) => {
    scans = changed = 0
    const [notes] = await Promise.all([reader.listNotes(view), reader.listNotes(view)])
    t.is(scans, 0, message + ': no full scan')
    t.is(changed, reads, message + ': notes read')
    t.alike(notes, await scan(view), message + ': same as a full scan')
  }

  await check(0, 'no change')
  await core.noteRename({ spaceId, noteId: ids[2], name: 'Renamed' })
  await check(1, 'rename')
  await core.noteUpdateText({ spaceId, noteId: ids[0], text: 'Hello' })
  await core.noteDelete({ spaceId, noteId: ids[1] })
  await check(2, 'edit and delete')
  for (let i = 0; i < 4; i++) await core.noteCreate({ spaceId, folderId: other, name: 'New ' + i })
  await check(4, 'new notes stay in key order')
  await core.folderDelete({ spaceId, folderId: other })
  await check(0, 'folder delete hides its notes')
  await core.folderRestore({ spaceId, folderId: other })
  await check(0, 'folder restore shows them again')
})

test('note list: a caller changing its copy does not change the next list', async function (t) {
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const { view, id: spaceId } = await core.ensurePersonalSpace({ seed: false })
  const { folderId } = await core.folderCreate({ spaceId, name: 'Notes' })
  await core.noteCreate({ spaceId, folderId, name: 'Kept' })
  ;(await reader.listNotes(view))[0].name = 'Changed'
  t.is((await reader.listNotes(view))[0].name, 'Kept')
})

test('note list: matches a full scan while two devices write at once', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const cores = []
  for (let i = 0; i < 2; i++) {
    const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
    await core.open()
    t.teardown(() => core.close())
    cores.push(core)
  }
  const [a, b] = cores
  const { id: spaceId } = await a.createSharedSpace('Shared')
  await b.joinSpace({ invite: (await a.createInvite({ spaceId, role: 'editor' })).invite })
  await waitFor(() => b.spaces.get(spaceId)?.writable)
  const { folderId } = await a.folderCreate({ spaceId, name: 'Notes' })
  await waitFor(async () => (await b.foldersList({ spaceId })).length === 1)

  // Make the histories diverge before reconnecting. With a live connection
  // writes can arrive in order, or only the other peer's view may be rewritten.
  await b.swarm.suspend()
  const forks = cores.map((core) => core.spaces.get(spaceId).view.core.fork)
  for (let round = 0; round < 12; round++) {
    await Promise.all(
      cores.map(async (core, i) => {
        const { noteId } = await core.noteCreate({ spaceId, folderId, name: `${round} from ${i}` })
        await core.noteRename({ spaceId, noteId, name: `${round} renamed by ${i}` })
      })
    )
    for (const core of cores) await reader.listNotes(core.spaces.get(spaceId).view)
  }
  await b.swarm.resume()
  await waitFor(
    async () => (await a.notesList({ spaceId })).length === 24 && (await b.notesList({ spaceId })).length === 24
  )
  t.ok(
    cores.some((core, i) => core.spaces.get(spaceId).view.core.fork !== forks[i]),
    'the view was rewritten at least once'
  )
  for (const core of cores) {
    const { view } = core.spaces.get(spaceId)
    await waitFor(async () => {
      const { version } = view
      const { fork } = view.core
      const pair = [await reader.listNotes(view), await scan(view)].map((list) => JSON.stringify(list))
      if (view.version !== version || view.core.fork !== fork) return false
      t.is(pair[0], pair[1])
      return true
    })
  }
})
