const test = require('brittle')
const tmp = require('test-tmp')
const b4a = require('b4a')
const SpacesCore = require('../lib/core')
const Presence = require('../lib/presence')
const { testnet, waitFor } = require('./helpers')

const DK = b4a.alloc(32, 7)
const NOTE = 'ab'.repeat(16)

// Two Presence instances wired through an in-memory duplex pair.
function wire(a, b) {
  const { Duplex } = require('streamx')
  const mk = () =>
    new Duplex({
      write(d, cb) {
        this.peer.push(d)
        cb()
      },
      final(cb) {
        this.peer.push(null)
        cb()
      }
    })
  const s1 = mk()
  const s2 = mk()
  s1.peer = s2
  s2.peer = s1
  s1.on('error', () => {})
  s2.on('error', () => {})
  a.attach(s1)
  b.attach(s2)
  return [s1, s2]
}

function pair(keyA, keyB, opts = {}) {
  const a = new Presence({ discoveryKey: DK, encryptionKey: keyA, ...opts })
  const b = new Presence({ discoveryKey: DK, encryptionKey: keyB, ...opts })
  const streams = wire(a, b)
  return { a, b, streams }
}

const KEY = b4a.alloc(32, 1)

test('presence: encrypted round trip between two peers', async function (t) {
  t.timeout(15000)
  const { a, b, streams } = pair(KEY, KEY)
  t.teardown(() => {
    a.destroy()
    b.destroy()
    streams.forEach((s) => s.destroy())
  })
  const got = []
  b.on('update', (m) => got.push(m))
  await waitFor(() => a.channels.size > 0 && b.channels.size > 0, 5000)
  const update = b4a.toString(b4a.from('hello cursor'), 'base64')
  a.publish(NOTE, update)
  await waitFor(() => got.length === 1, 5000)
  t.alike(got[0], { noteId: NOTE, update })
})

test('presence: frames sealed with another key are dropped', async function (t) {
  t.timeout(15000)
  const { a, b, streams } = pair(KEY, b4a.alloc(32, 2))
  t.teardown(() => {
    a.destroy()
    b.destroy()
    streams.forEach((s) => s.destroy())
  })
  let n = 0
  b.on('update', () => n++)
  await waitFor(() => a.channels.size > 0 && b.channels.size > 0, 5000)
  a.publish(NOTE, 'AAAA')
  await new Promise((resolve) => setTimeout(resolve, 500))
  t.is(n, 0, 'wrong key never emits')
})

test('presence: size, noteId, base64 and rate limits (direct frames)', async function (t) {
  let now = 1000
  const p = new Presence({ discoveryKey: DK, encryptionKey: KEY, now: () => now })
  const got = []
  p.on('update', (m) => got.push(m))
  const entry = { tokens: 20, last: now }
  const key = Presence.deriveKey(KEY)
  const send = (obj, k = key) => p._onWire(entry, Presence.seal(k, b4a.from(JSON.stringify(obj))))

  send({ n: NOTE, u: 'AAAA' })
  t.is(got.length, 1, 'valid frame accepted')
  send({ n: 'zz', u: 'AAAA' })
  send({ n: 'AB'.repeat(16), u: 'AAAA' })
  send({ n: NOTE, u: 'not base64!' })
  send({ n: NOTE, u: 5 })
  t.is(got.length, 1, 'bad noteId / non-base64 dropped')
  send({ n: NOTE, u: b4a.toString(b4a.alloc(4097), 'base64') })
  t.is(got.length, 1, 'oversized update dropped')
  send({ n: NOTE, u: b4a.toString(b4a.alloc(4096), 'base64') })
  t.is(got.length, 2, '4096-byte update accepted')
  p._onWire(entry, b4a.alloc(Presence.MAX_WIRE_BYTES + 1))
  p._onWire(entry, b4a.from('garbage that is not a box, long enough to pass length checks.....'))
  t.is(got.length, 2, 'oversized wire / garbage dropped')

  // token bucket: 20 msg/s
  const rate = { tokens: 20, last: now }
  let accepted = 0
  p.removeAllListeners('update')
  p.on('update', () => accepted++)
  const frame = Presence.seal(key, b4a.from(JSON.stringify({ n: NOTE, u: 'AAAA' })))
  for (let i = 0; i < 50; i++) p._onWire(rate, frame)
  t.is(accepted, 20, 'burst capped at 20')
  now += 1000
  for (let i = 0; i < 50; i++) p._onWire(rate, frame)
  t.is(accepted, 40, 'refills at 20/s')
  p.destroy()
})

test('presence: destroy closes channels', async function (t) {
  t.timeout(15000)
  const { a, b, streams } = pair(KEY, KEY)
  t.teardown(() => {
    b.destroy()
    streams.forEach((s) => s.destroy())
  })
  await waitFor(() => a.channels.size > 0 && b.channels.size > 0, 5000)
  a.destroy()
  await waitFor(() => b.channels.size === 0, 5000)
  t.is(a.channels.size, 0)
  t.is(a.publish(NOTE, 'AAAA'), 0, 'publish after destroy is a no-op')
})

test('presence.publish on A emits presence.update on B (two cores)', async function (t) {
  t.timeout(60000)
  const tn = await testnet(t)
  const mk = async () => {
    const x = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
    await x.open()
    t.teardown(() => x.close())
    return x
  }
  const a = await mk()
  const b = await mk()
  const shared = await a.createSharedSpace('P')
  const spaceId = shared.id
  const invite = await a.createInvite({ spaceId, role: 'editor' })
  await b.joinSpace({ invite: invite.invite })
  await waitFor(() => b.spaces.get(spaceId) && b.spaces.get(spaceId).writable)

  const events = []
  b.on('event', (name, data) => {
    if (name === 'presence.update') events.push(data)
  })
  const aEvents = []
  a.on('event', (name, data) => {
    if (name === 'presence.update') aEvents.push(data)
  })
  const update = b4a.toString(b4a.from('cursor-state'), 'base64')
  await waitFor(() => {
    const s = a.spaces.get(spaceId)
    return s && s.presence && s.presence.channels.size > 0
  }, 30000)
  await a.presencePublish({ spaceId, noteId: NOTE, update })
  await waitFor(() => events.length > 0, 20000)
  t.alike(events[0], { spaceId, noteId: NOTE, update })
  t.is(aEvents.length, 0, 'sender does not echo to itself')

  const err = await a
    .presencePublish({ spaceId, noteId: NOTE, update: b4a.toString(b4a.alloc(4097), 'base64') })
    .catch((e) => e)
  t.is(err && err.code, 'INVALID_INPUT', 'oversized update rejected')
})

test('presence: linked devices exchange cursors in Personal and account-shared spaces after reconnect', async function (t) {
  t.timeout(180000)
  const tn = await testnet(t)
  const make = async () => {
    const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap, platform: 'windows' })
    await core.open()
    t.teardown(() => core.close())
    await core.ensurePersonalSpace()
    return core
  }
  const a = await make()
  const b = await make()
  const requests = []
  a.on('event', (name, data) => {
    if (name === 'link.request') requests.push(data)
  })
  const link = await a.accountLinkCreate()
  const joining = b.accountLinkJoin({ code: link.code, deviceName: 'Second PC' })
  joining.catch(() => {})
  await waitFor(() => requests.length > 0, 60000)
  await a.linkRespond({ linkId: link.linkId, requestId: requests[0].requestId, allow: true })
  await joining
  t.is(a.personId, b.personId, 'same person, different devices')
  const shared = await a.createSharedSpace('Account team')
  await waitFor(() => b.spaces.has(shared.id) && b.spaces.get(shared.id).writable, 60000)
  const ids = [a.account.personal().id, shared.id]
  const noteIds = new Map()
  const received = [[], []]
  for (const [index, core] of [a, b].entries()) {
    core.on('event', (name, data) => {
      if (name === 'presence.update') received[index].push(data)
    })
  }
  const exchange = async (round) => {
    for (const spaceId of ids) {
      await waitFor(() => [a, b].every((core) => core.spaces.get(spaceId)?.presence?.channels.size > 0), 60000)
      if (round === 0) {
        const { folderId } = await a.folderCreate({ spaceId, name: 'Cursors' })
        const { noteId } = await a.noteCreateText({ spaceId, folderId, name: 'N', text: 'hi' })
        noteIds.set(spaceId, noteId)
      }
      const noteId = noteIds.get(spaceId)
      for (const [index, core] of [a, b].entries()) {
        const update = b4a.toString(b4a.from('cursor-' + round + '-' + index), 'base64')
        const expected = { spaceId, noteId, update }
        await core.presencePublish(expected)
        await waitFor(
          () =>
            received[1 - index].some(
              (event) => event.spaceId === spaceId && event.noteId === noteId && event.update === update
            ),
          10000
        )
        t.pass(
          (index === 0 ? 'A to B' : 'B to A') +
            ' in ' +
            (spaceId === ids[0] ? 'Personal' : 'shared') +
            ' round ' +
            round
        )
      }
    }
  }
  await exchange(0)
  await Promise.all(
    [...b.conns].map(
      (conn) =>
        new Promise((resolve) => {
          conn.once('close', resolve)
          conn.destroy()
        })
    )
  )
  for (const core of [a, b])
    for (const spaceId of ids) await core.spaces.get(spaceId).discovery.refresh({ client: true, server: true })
  await exchange(1)
})
