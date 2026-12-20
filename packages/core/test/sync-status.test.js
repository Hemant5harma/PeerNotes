const test = require('brittle')
const tmp = require('test-tmp')
const Y = require('yjs')
const SpacesCore = require('../lib/core')
const { testnet, waitFor } = require('./helpers')

test('sync.status lists spaces with solo state', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const personal = await core.ensurePersonalSpace({ seed: false })
  const status = await core.syncStatus()
  t.ok(Array.isArray(status), 'returns an array')
  const entry = status.find((s) => s.spaceId === personal.id)
  t.ok(entry, 'includes the personal space')
  t.is(entry.state, 'solo', 'solo when no other device')
  t.is(entry.activeOthers, 0)
  t.alike(entry.peers, [])
})

test('sync.status tracks connected peers and confirms delivery of committed edits', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  let skipped = 0
  async function open(platform) {
    const core = new SpacesCore({
      storageDir: await tmp(t),
      bootstrap: tn.bootstrap,
      platform,
      now: () => Date.now() + skipped,
      commitTiming: { idleMs: 60000, maxPendingMs: 120000 }
    })
    await core.open()
    t.teardown(() => core.close())
    return core
  }

  const a = await open('android')
  const b = await open('windows')
  const space = await a.createSharedSpace('Sync status')
  const spaceId = space.id
  const get = async (core) => (await core.syncStatus()).find((status) => status.spaceId === spaceId)
  const folder = await a.folderCreate({ spaceId, name: 'Notes' })
  const { noteId } = await a.noteCreateText({ spaceId, folderId: folder.folderId, name: 'Test', text: 'first' })
  const params = { spaceId, noteId }
  const invite = await a.createInvite({ spaceId, role: 'editor' })
  await b.joinSpace({ invite: invite.invite })
  // The joined device publishes its name just after it becomes a writer.
  await waitFor(async () => (await get(a)).peers[0]?.deviceLabel === 'Windows PC')
  await b.suspend()
  await a.suspend()
  await a.resume()
  await waitFor(async () => (await get(a)).state === 'searching')
  skipped = 16000
  const waiting = await get(a)
  t.is(waiting.state, 'no-peers', 'the search window ends with the other device offline')
  t.alike(waiting.peers, [])

  const changes = []
  a.on('event', (name, data) => {
    if (name === 'sync.changed') changes.push(data)
  })
  await b.resume()
  let aStatus, bStatus
  const converge = () =>
    waitFor(async () => {
      aStatus = await get(a)
      bStatus = await get(b)
      return aStatus.state === 'up-to-date' && bStatus.state === 'up-to-date'
    })
  await converge()
  t.alike(aStatus.peers, [{ displayName: '', deviceLabel: 'Windows PC', upToDate: true }])
  t.alike(bStatus.peers, [{ displayName: '', deviceLabel: 'Android phone', upToDate: true }])
  await waitFor(() => changes.some((data) => data.spaceId === spaceId))
  t.alike(changes[0], { spaceId })

  const current = await a.noteGet(params)
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Buffer.from(current.ydoc, 'base64'))
  const before = Y.encodeStateVector(doc)
  doc.getText('md').insert(5, ' edit')
  const update = Buffer.from(Y.encodeStateAsUpdate(doc, before)).toString('base64')
  doc.destroy()

  const streams = [...b.conns]
  t.ok(streams.length > 0, 'connected streams to pause')
  for (const stream of streams) stream.pause()
  try {
    await a.noteUpdate({ ...params, update })
    t.is(space.pendingNotes.size, 1, 'the edit is journaled before committing')
    t.is((await get(a)).state, 'syncing', 'a journaled edit is still pending')
    await a.commitNote(space, noteId)
    t.is(space.pendingNotes.size, 0)
    const sending = await get(a)
    t.is(sending.state, 'syncing', 'the peer is connected but has not received the committed edit')
    t.is(sending.peers[0]?.upToDate, false)
    t.is((await b.noteGet(params)).body, 'first')
  } finally {
    for (const stream of streams) stream.resume()
  }
  await converge()
  t.is((await b.noteGet(params)).body, 'first edit', 'the peer holds the edit before reporting up to date')
  await b.close()
  await waitFor(async () => (await get(a)).state === 'no-peers')
  t.alike((await get(a)).peers, [], 'disconnect removes the peer even after delivery')
})
