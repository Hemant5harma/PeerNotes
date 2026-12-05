const test = require('brittle')
const tmp = require('test-tmp')
const createTestnet = require('hyperdht/testnet')
const b4a = require('b4a')
const Y = require('yjs')
const SpacesCore = require('../lib/core')
const reader = require('../lib/reader')

async function waitFor(fn, ms = 60000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('waitFor timeout')
}

function textToUpdate(text) {
  const doc = new Y.Doc()
  doc.getText('md').insert(0, text)
  return b4a.toString(Y.encodeStateAsUpdate(doc), 'base64')
}

test('invite + join: B joins A shared space, becomes writable, converges', async function (t) {
  t.timeout(120000)
  const tn = await createTestnet(3)
  const a = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await a.open()
  const b = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await b.open()
  t.teardown(() => a.close())
  t.teardown(() => b.close())
  t.teardown(() => tn.destroy())

  const shared = await a.createSharedSpace('Shared')
  const spaceId = shared.id

  const invite = await a.createInvite({ spaceId, role: 'editor' })
  t.ok(invite.invite.startsWith('peernotes1:'), 'invite text')

  const result = await b.joinSpace({ invite: invite.invite })
  t.is(result.spaceId, spaceId, 'B joined the space')

  await waitFor(() => {
    const s = b.spaces.get(spaceId)
    return s && s.writable
  })

  // members visible on both
  const aPersons = (await a.membersList({ spaceId })).persons
  const bPersons = (await b.membersList({ spaceId })).persons
  t.ok(aPersons.length >= 2, 'A sees owner + B')
  t.ok(
    bPersons.some((p) => p.personId === b.personId),
    'B sees its own person'
  )

  // B's device is an editor-linked device
  const bDevices = (await b.membersList({ spaceId })).devices
  t.ok(
    bDevices.some((d) => d.writer === b.spaces.get(spaceId).myWriter),
    'B device present'
  )

  // A writes a note, B receives it
  const { folderId } = await a.folderCreate({ spaceId, name: 'Work', order: 'a0' })
  const { noteId } = await a.noteCreate({
    spaceId,
    folderId,
    name: 'From A',
    order: 'a0',
    update: textToUpdate('hello from A')
  })

  await waitFor(async () => {
    const notes = await b.notesList({ spaceId })
    if (!notes.some((n) => n.noteId === noteId)) return false
    // the note entry can land a moment before its body update
    return (await b.noteGet({ spaceId, noteId })).body === 'hello from A'
  })
  const note = await b.noteGet({ spaceId, noteId })
  t.is(note.body, 'hello from A', 'B received A note body')
})

test('viewer invite: viewer device is non-indexer and edits rejected', async function (t) {
  t.timeout(120000)
  const tn = await createTestnet(3)
  const a = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await a.open()
  const b = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await b.open()
  t.teardown(() => a.close())
  t.teardown(() => b.close())
  t.teardown(() => tn.destroy())

  const shared = await a.createSharedSpace('ReadOnly')
  const spaceId = shared.id
  const invite = await a.createInvite({ spaceId, role: 'viewer' })
  await b.joinSpace({ invite: invite.invite })

  await waitFor(() => {
    const s = b.spaces.get(spaceId)
    return s && s.writable
  })

  const bDevice = await reader.getDevice(b.spaces.get(spaceId).view, b.spaces.get(spaceId).myWriter)
  t.is(bDevice.indexer, false, 'viewer device is non-indexer')

  // viewer tries to create a folder — apply rejects it (invalid count grows)
  const before = (await reader.getMeta(b.spaces.get(spaceId).view)).invalidCount
  await t.exception(b.folderCreate({ spaceId, name: 'Viewer attempt', order: 'a0' }), { code: 'INVALID_INPUT' })
  await waitFor(async () => {
    const m = await reader.getMeta(a.spaces.get(spaceId).view)
    return m.invalidCount > before
  })
  const after = await reader.getMeta(a.spaces.get(spaceId).view)
  t.ok(after.invalidCount > before, 'viewer folder.create rejected on apply')
})

test('concurrent pair requests: one invite is claimed by exactly one writer', async function (t) {
  t.timeout(60000)
  const a = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await a.open()
  t.teardown(() => a.close())

  const shared = await a.createSharedSpace('Race')
  const spaceId = shared.id
  await a.createInvite({ spaceId, role: 'editor' })
  const rec = a.registry.loadInvites(shared.localId)[0]

  // two different joiners present the same unused invite at the same moment
  function fakeRequest(personByte, writerByte) {
    const userData = b4a.concat([b4a.alloc(32, personByte), b4a.alloc(32, writerByte)])
    return {
      confirmed: 0,
      inviteId: b4a.from(rec.inviteId, 'hex'),
      open() {
        return userData
      },
      confirm() {
        this.confirmed++
      }
    }
  }
  const r1 = fakeRequest(0x51, 0x61)
  const r2 = fakeRequest(0x52, 0x62)
  await Promise.all([a._onPairRequestInner(shared, r1), a._onPairRequestInner(shared, r2)])

  t.is(r1.confirmed + r2.confirmed, 1, 'exactly one request is accepted')
  const winner = r1.confirmed ? r1 : r2
  const winnerWriter = winner === r1 ? '61'.repeat(32) : '62'.repeat(32)
  const loserWriter = winner === r1 ? '62'.repeat(32) : '61'.repeat(32)
  t.ok(await reader.getDevice(shared.view, winnerWriter), 'winner device added')
  t.is(await reader.getDevice(shared.view, loserWriter), null, 'loser device not added')
  t.is(a.registry.loadInvites(shared.localId)[0].usedBy, winnerWriter, 'invite is recorded as used by the winner')

  // the winner retrying is still accepted (idempotent), a third writer is not
  const retry = fakeRequest(winner === r1 ? 0x51 : 0x52, winner === r1 ? 0x61 : 0x62)
  await a._onPairRequestInner(shared, retry)
  t.is(retry.confirmed, 1, 'same writer may retry')
  const third = fakeRequest(0x53, 0x63)
  await a._onPairRequestInner(shared, third)
  t.is(third.confirmed, 0, 'a third writer is refused')
})

test('pairing write failures release claims and allow the same writer to retry', async function (t) {
  const a = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await a.open()
  t.teardown(() => a.close())
  const space = await a.createSharedSpace('Failure')
  const invite = await a.createInvite({ spaceId: space.id, role: 'editor' })
  const person = '51'.repeat(32)
  const writer = '61'.repeat(32)
  const request = {
    inviteId: b4a.from(invite.inviteId, 'hex'),
    open: () => b4a.from(person + writer, 'hex'),
    confirm() {
      this.confirmed = true
    }
  }
  const write = space.write.bind(space)
  space.write = async (type, payload) => {
    if (type === 'member.add') throw new Error('injected member write failure')
    return write(type, payload)
  }
  await a._onPairRequestInner(space, request)
  t.is(a.registry.loadInvites(space.localId)[0].usedBy, null)
  t.is(await reader.getPerson(space.view, person), null, 'no partial person')
  space.write = async (type, payload) => {
    if (type === 'device.add') throw new Error('injected device write failure')
    return write(type, payload)
  }
  await a._onPairRequestInner(space, request)
  const pending = a.registry.loadInvites(space.localId)[0]
  t.is(pending.usedBy, null, 'partial write releases claim')
  t.is(pending.pendingPerson, person)
  t.is(pending.pendingWriter, writer, 'retry is bound to writer')
  t.is((await reader.getPerson(space.view, person)).status, 'removed', 'partial member compensated')
  t.is(await reader.getDevice(space.view, writer), null)
  space.write = write
  await a._onPairRequestInner(space, request)
  t.ok(request.confirmed, 'same writer retry succeeds')
  t.is((await reader.getPerson(space.view, person)).status, 'active')
  t.is((await reader.getDevice(space.view, writer)).status, 'active')
  t.absent(a.registry.loadInvites(space.localId)[0].pendingPerson, 'pending state cleared')
})

test('join writable timeout removes half-joined space and registry, then retries', async function (t) {
  t.timeout(120000)
  const tn = await createTestnet(3)
  t.teardown(() => tn.destroy())
  const a = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  const b = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap, joinWritableTimeoutMs: 150 })
  await a.open()
  await b.open()
  t.teardown(() => a.close())
  t.teardown(() => b.close())
  const space = await a.createSharedSpace('Timeout')
  const spaceId = space.id
  const invite = await a.createInvite({ spaceId, role: 'editor' })
  const addCandidate = b.pairing.addCandidate.bind(b.pairing)
  b.pairing.addCandidate = ({ onadd }) => {
    setImmediate(() => onadd({ key: space.base.key, encryptionKey: space.base.encryptionKey }))
    return { close: async () => {} }
  }
  let error
  try {
    await b.joinSpace({ invite: invite.invite })
  } catch (err) {
    error = err
  }
  t.is(error && error.code, 'JOIN_TIMEOUT')
  t.absent(b.spaces.has(spaceId), 'half space closed')
  t.absent(
    b.registry._reg.notebooks.some((entry) => entry.key === spaceId),
    'registry rolled back'
  )
  b.pairing.addCandidate = addCandidate
  b.joinWritableTimeoutMs = 60000
  const joined = await b.joinSpace({ invite: invite.invite })
  t.is(joined.spaceId, spaceId, 'retry avoids ALREADY_JOINED')
  // Exercise the real Autobase 7.28 demotion API, not only the fake host.
  await a.memberUpdate({ spaceId, person: b.personId, role: 'viewer', displayName: '' })
  await waitFor(async () => !(await reader.getDevice(space.view, b.spaces.get(spaceId).myWriter)).indexer)
  await waitFor(async () => (await reader.getPerson(b.spaces.get(spaceId).view, b.personId)).role === 'viewer')
  t.is((await reader.getDevice(b.spaces.get(spaceId).view, b.spaces.get(spaceId).myWriter)).indexer, false)
})

test('creating an invite prunes long-expired records and keeps live and pending ones (regression)', async function (t) {
  const a = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await a.open()
  t.teardown(() => a.close())
  const { id: spaceId } = await a.createSharedSpace('Shared')
  const space = a.spaces.get(spaceId)
  const day = 24 * 60 * 60 * 1000
  const now = Date.now()
  const old = (inviteId, extra) => ({
    inviteId,
    role: 'editor',
    createdAt: now - 5 * day,
    expires: now - 3 * day,
    usedBy: null,
    revoked: false,
    ...extra
  })
  a.registry.saveInvites(space.localId, [
    old('stale'),
    old('stale-used', { usedBy: 'ab'.repeat(32) }),
    old('stale-pending', { pendingPerson: 'cd'.repeat(32), pendingWriter: 'ef'.repeat(32) }),
    old('recently-expired', { expires: now - 60 * 1000 })
  ])
  for (let i = 0; i < 3; i++) await a.createInvite({ spaceId, role: 'editor' })
  const ids = a.registry.loadInvites(space.localId).map((r) => r.inviteId)
  t.absent(ids.includes('stale'), 'long-expired record pruned')
  t.absent(ids.includes('stale-used'), 'long-expired used record pruned')
  t.ok(ids.includes('stale-pending'), 'pending record kept')
  t.ok(ids.includes('recently-expired'), 'recently expired record kept')
  t.is(ids.length, 5, 'pending + recent + 3 new')
})

test('creating an invite keeps an expired claim until pairing settles (regression)', async function (t) {
  const a = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await a.open()
  t.teardown(() => a.close())
  const { id: spaceId } = await a.createSharedSpace('Shared')
  const space = a.spaces.get(spaceId)
  const { inviteId } = await a.createInvite({ spaceId, role: 'editor' })
  const write = space.write
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  let onClaimed
  const claimed = new Promise((resolve) => {
    onClaimed = resolve
  })
  space.write = async function (op, payload) {
    if (op !== 'member.add') return write.call(this, op, payload)
    onClaimed()
    await gate
    throw new Error('pairing interrupted')
  }
  const pairing = a._onPairRequestInner(space, {
    inviteId: Buffer.from(inviteId, 'hex'),
    open: () => Buffer.alloc(64, 1),
    confirm: () => t.fail('interrupted pairing must not confirm')
  })
  const records = () => a.registry.loadInvites(space.localId)
  const find = () => records().find((rec) => rec.inviteId === inviteId)
  try {
    await Promise.race([
      claimed,
      pairing.then(() => {
        throw new Error('pairing ended before claiming the invite')
      })
    ])
    t.ok(find().usedBy, 'claim persisted')
    const list = records()
    list.find((rec) => rec.inviteId === inviteId).expires = Date.now() - 3 * 24 * 60 * 60 * 1000
    a.registry.saveInvites(space.localId, list)
    await a.createInvite({ spaceId, role: 'editor' })
    t.ok(find(), 'active claim kept')
  } finally {
    release()
    await pairing
    space.write = write
  }
  await a.createInvite({ spaceId, role: 'editor' })
  t.absent(find(), 'expired record pruned after claim ends')
})
