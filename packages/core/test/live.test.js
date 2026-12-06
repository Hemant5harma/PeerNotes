const test = require('brittle')
const tmp = require('test-tmp')
const b4a = require('b4a')
const Y = require('yjs')
const Hypercore = require('hypercore')
const crypto = require('hypercore-crypto')
const sodium = require('sodium-native')
const c = require('compact-encoding')
const SpacesCore = require('../lib/core')
const createDispatcher = require('../lib/dispatcher')
const reader = require('../lib/reader')
const { testnet, waitFor } = require('./helpers')
const { LIVE_MAX_FRAME_BYTES, LIVE_MAX_FRAMES_PER_SEC, LIVE_MAX_CHANNEL_FRAMES_PER_SEC } = require('../lib/constants')

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function make(t, tn, options = {}) {
  const core = new SpacesCore({
    storageDir: await tmp(t),
    bootstrap: tn.bootstrap,
    commitTiming: { idleMs: 60000, maxPendingMs: 120000 },
    ...options
  })
  await core.open()
  t.teardown(() => core.close())
  return core
}

async function join(a, b, spaceId, role = 'editor') {
  const invite = await a.createInvite({ spaceId, role })
  await b.joinSpace({ invite: invite.invite })
  await waitFor(async () => {
    const space = b.spaces.get(spaceId)
    return space && (await reader.getDevice(space.view, space.myWriter))
  })
}

async function subscribed(a, b, params) {
  await a.notesOpen(params)
  await b.notesOpen(params)
  await waitFor(() => [...a.spaces.get(params.spaceId).live.channels].some((entry) => entry.notes.has(params.noteId)))
}

async function delta(core, params, text) {
  const got = await core.noteGet(params)
  const doc = new Y.Doc()
  if (got.ydoc) Y.applyUpdate(doc, b4a.from(got.ydoc, 'base64'))
  const before = Y.encodeStateVector(doc)
  doc.getText('md').insert(doc.getText('md').length, text)
  const buf = b4a.from(Y.encodeStateAsUpdate(doc, before))
  doc.destroy()
  return buf
}

function events(core, params) {
  const got = []
  core.on('event', (name, data) => {
    if (name === 'note.remoteUpdate' && data.spaceId === params.spaceId && data.noteId === params.noteId) got.push(data)
  })
  return got
}

test('live: draft cleanup keeps peer text visible only in the live cache', async (t) => {
  t.timeout(120000)
  const tn = await testnet(t)
  const a = await make(t, tn)
  const b = await make(t, tn)
  const space = await a.createSharedSpace('Drafts')
  const spaceId = space.id
  await join(a, b, spaceId)
  const { folderId } = await a.folderCreate({ spaceId, name: 'Notes' })
  const peer = b.spaces.get(spaceId)
  const dispatch = createDispatcher(() => a, { mobile: true })

  const { noteId } = await a.noteCreateText({ spaceId, folderId, name: 'Untitled', text: '' })
  const params = { spaceId, noteId }
  await waitFor(() => reader.getNote(peer.view, noteId))
  await subscribed(a, b, params)
  const update = b4a.toString(await delta(b, params, 'A peer started writing'), 'base64')
  await b.noteUpdate({ ...params, update })
  t.ok(peer.pendingNotes.has(noteId), 'the edit is journaled on the other peer')
  await waitFor(async () => (await a.cache.text(spaceId, noteId)) === 'A peer started writing')
  t.is((await a.noteGet(params)).body, '', 'the edit is still absent from the committed view')

  t.alike(await dispatch.handle('notes.deleteEmpty', params), { ok: true, result: { deleted: false } })
  t.is((await a.noteGet(params)).deleted, false, 'cleanup leaves the draft open before the edit commits')
  t.alike(await b.noteDelete(params, true), { deleted: false }, 'local cleanup flushes its journal')
  await waitFor(async () => (await a.noteGet(params)).body === 'A peer started writing')
  for (const core of [a, b]) {
    const note = await core.noteGet(params)
    t.is(note.body, 'A peer started writing')
    t.is(note.deleted, false, 'both peers keep the draft after the journal commits')
  }
})

// Send crafted sealed frames over the real Protomux channel. This intentionally
// bypasses Live.publish validation to exercise the receiver's hostile-input path.
function wire(space, buf, overrides = {}, discoveryKey = space.discoveryKey) {
  const msg = {
    note: space._testNote,
    writer: space.base.local.key,
    publicKey: space.base.local.keyPair.publicKey,
    seq: 123,
    update: buf,
    ...overrides
  }
  const signed = b4a.concat([
    b4a.from('peernotes/live/1'),
    discoveryKey,
    b4a.from(msg.note, 'hex'),
    msg.writer,
    c.encode(c.uint64, msg.seq),
    crypto.hash(msg.update)
  ])
  const sig = crypto.sign(signed, space.base.local.keyPair.secretKey)
  if (overrides.altered) sig[0] ^= 1
  const plain = b4a.concat([
    c.encode(c.uint, 1),
    c.encode(c.string, msg.note),
    msg.writer,
    msg.publicKey,
    c.encode(c.uint, msg.seq),
    c.encode(c.buffer, msg.update),
    sig
  ])
  const nonce = crypto.randomBytes(24)
  const box = b4a.alloc(plain.length + 16)
  sodium.crypto_secretbox_easy(box, plain, nonce, space.live.key)
  return b4a.concat([nonce, box])
}

test('live: delivery, subscriptions, ephemeral state, duplicates and durable catch-up on real cores', async (t) => {
  t.timeout(120000)
  const tn = await testnet(t)
  const a = await make(t, tn)
  let b = await make(t, tn)
  const noLive = await make(t, tn, { liveSync: false })
  const space = await a.createSharedSpace('Live')
  const spaceId = space.id
  await join(a, b, spaceId)
  await join(a, noLive, spaceId)
  const { folderId } = await a.folderCreate({ spaceId, name: 'F' })
  const { noteId } = await a.noteCreateText({ spaceId, folderId, name: 'N', text: 'base' })
  const params = { spaceId, noteId }
  await waitFor(async () => {
    try {
      return (await b.noteGet(params)).body === 'base' && (await noLive.noteGet(params)).body === 'base'
    } catch {
      return false
    }
  })
  await subscribed(a, b, params)
  await delay(100) // let the membership reload debounce settle before priming
  await b.cache.get(spaceId, noteId)
  let received = events(b, params)
  const noLiveEvents = events(noLive, params)
  const before = space.base.local.length
  const buf = await delta(a, params, ' LIVE')
  const saved = a.noteUpdate({ ...params, update: b4a.toString(buf, 'base64') })
  await waitFor(() => received.length === 1)
  t.is((await b.noteGet(params)).body, 'base', 'live delivery precedes durable text')
  t.is(space.base.local.length, before, 'live frames do not append to the sender log')
  t.is(await b.cache.text(spaceId, noteId), 'base LIVE', 'open receiver sees typing')
  t.is(noLiveEvents.length, 0, 'peer without live channel sees nothing yet')
  await saved

  // Restart the receiver while the sender still has only journalled state.
  const storageDir = b.storageDir
  const receiverSpace = b.spaces.get(spaceId)
  const receiverLength = receiverSpace.base.local.length
  await b.close()
  b = new SpacesCore({ storageDir, bootstrap: tn.bootstrap })
  await b.open()
  t.teardown(() => b.close())
  t.is((await b.noteGet(params)).body, 'base', 'receiver restart discards ephemeral text')
  t.is(b.spaces.get(spaceId).base.local.length, receiverLength, 'receiver stored no live frame')
  await b.notesOpen(params)
  await waitFor(() =>
    [...space.live.channels].some(
      (e) => e.notes.has(noteId) && e.mux.stream.remotePublicKey.equals(b.swarm.keyPair.publicKey)
    )
  )
  received = events(b, params)
  // Apply live a second time to the restarted receiver, then commit its copy.
  space.live.publish(noteId, buf)
  await waitFor(() => received.length === 1)
  await a.notesClose(params)
  await waitFor(
    async () => (await b.noteGet(params)).body === 'base LIVE' && (await noLive.noteGet(params)).body === 'base LIVE'
  )
  await delay(150)
  t.is(received.length, 1, 'durable copy of a live edit is not re-emitted')
  t.ok(noLiveEvents.length > 0, 'durable edits missed live are emitted')

  await b.notesClose(params)
  await waitFor(() =>
    [...space.live.channels]
      .filter((e) => e.mux.stream.remotePublicKey.equals(b.swarm.keyPair.publicKey))
      .every((e) => !e.notes.has(noteId))
  )
  const liveReceived = []
  b.spaces.get(spaceId).live.on('edit', (edit) => liveReceived.push(edit))
  const unopened = await delta(a, params, ' DURABLE')
  t.is(space.live.publish(noteId, unopened), 0, 'no frames routed to peers without the note open')
  await delay(100)
  t.is(liveReceived.length, 0, 'unopened receiver gets no live frame')
  const count = received.length
  await a.noteUpdate({ ...params, update: b4a.toString(unopened, 'base64') })
  await a.notesClose(params)
  await waitFor(() => received.length > count)
  t.is((await b.noteGet(params)).body, 'base LIVE DURABLE', 'missed live edit arrives durably')

  await noLive.noteUpdateText({ ...params, text: 'without live sync' })
  await waitFor(
    async () =>
      (await a.noteGet(params)).body === 'without live sync' && (await b.noteGet(params)).body === 'without live sync'
  )
  t.is(
    (await noLive.noteGet(params)).body,
    (await a.noteGet(params)).body,
    'peers with and without live sync converge in both directions'
  )
})

test('live: three real cores emit one remote update per edit per receiver', async (t) => {
  t.timeout(120000)
  const tn = await testnet(t)
  const cores = [await make(t, tn), await make(t, tn), await make(t, tn)]
  const space = await cores[0].createSharedSpace('Forwarded live edits')
  const spaceId = space.id
  await join(cores[0], cores[1], spaceId)
  await join(cores[0], cores[2], spaceId)
  const { folderId } = await cores[0].folderCreate({ spaceId, name: 'F' })
  const { noteId } = await cores[0].noteCreateText({ spaceId, folderId, name: 'N', text: 'base' })
  const params = { spaceId, noteId }
  for (const core of cores) {
    await waitFor(async () => {
      try {
        return (await core.noteGet(params)).body === 'base'
      } catch {
        return false
      }
    })
    await core.notesOpen(params)
  }
  await waitFor(() =>
    cores.every((core) => [...core.spaces.get(spaceId).live.channels].some((e) => e.notes.has(noteId)))
  )
  await delay(150) // settle membership reloads before observing live-only updates
  const received = cores.map((core) => events(core, params))
  const expected = [0, 0, 0]
  for (const [origin, core] of cores.entries()) {
    const buf = await delta(core, params, ` from ${origin}`)
    core.spaces.get(spaceId).live.publish(noteId, buf)
    for (let i = 0; i < cores.length; i++) if (i !== origin) expected[i]++
    await waitFor(() => received.every((got, i) => got.length >= expected[i]))
    await delay(100)
    t.alike(
      received.map((got) => got.length),
      expected,
      `origin ${origin} reaches every receiver exactly once`
    )
  }
})

test('live: manifest binding, viewer and removed-device injection, role changes and reload', async (t) => {
  t.timeout(120000)
  const tn = await testnet(t)
  const a = await make(t, tn)
  const b = await make(t, tn)
  const viewer = await make(t, tn)
  const space = await a.createSharedSpace('Auth')
  const spaceId = space.id
  await join(a, b, spaceId)
  await join(a, viewer, spaceId, 'viewer')
  const { folderId } = await a.folderCreate({ spaceId, name: 'F' })
  const { noteId } = await a.noteCreateText({ spaceId, folderId, name: 'N', text: 'base' })
  const params = { spaceId, noteId }
  await waitFor(async () => {
    try {
      return (await b.noteGet(params)).body === 'base' && (await viewer.noteGet(params)).body === 'base'
    } catch {
      return false
    }
  })
  await subscribed(b, a, params)
  await viewer.notesOpen(params)
  const remote = b.spaces.get(spaceId)
  const vspace = viewer.spaces.get(spaceId)
  await waitFor(() => [...vspace.live.channels].some((e) => e.notes.has(noteId)))
  const template = space.base.local.manifest
  const manifest = {
    ...template,
    signers: [{ ...template.signers[0], publicKey: remote.base.local.keyPair.publicKey }]
  }
  t.alike(
    Hypercore.key(manifest),
    remote.base.local.key,
    'real second device writer is derived locally from its signer'
  )
  t.absent(remote.base.local.key.equals(remote.base.local.keyPair.publicKey), 'writer is not Ed25519 public key')
  t.ok(await space.live.authorize(remote.myWriter, remote.base.local.keyPair.publicKey))
  t.absent(
    await space.live.authorize(remote.myWriter, crypto.keyPair().publicKey),
    'different signer cannot claim cached writer'
  )
  await delay(100)
  await a.cache.get(spaceId, noteId)
  const got = events(a, params)
  const evil = await delta(viewer, params, ' VIEWER')
  vspace.live.publish(noteId, evil)
  await delay(150)
  t.is(got.length, 0, 'viewer injection rejected')
  await t.exception(viewer.noteUpdate({ ...params, update: b4a.toString(evil, 'base64') }), { code: 'NOT_WRITABLE' })

  const liveOnly = await delta(b, params, ' LIVE-ONLY')
  remote.live.publish(noteId, liveOnly)
  await waitFor(() => got.length === 1)
  t.is(await a.cache.text(spaceId, noteId), 'base LIVE-ONLY')
  await a.notesOpen(params) // two pins must survive invalidation
  let reloads = 0
  a.on('event', (name, data) => {
    if (name === 'note.reload' && data.spaceId === spaceId) reloads++
  })
  await a.memberUpdate({ spaceId, person: b.personId, role: 'viewer' })
  await waitFor(() => reloads > 0)
  t.is((await a.noteGet(params)).body, 'base', 'reload excludes demoted editor live-only text')
  t.is(await a.cache.text(spaceId, noteId), 'base', 'membership change drops cached live-only state')
  const pins = [...a.cache._pins.values()].filter((pin) => pin.spaceId === spaceId)
  t.is(pins[0].count, 2, 'membership invalidation preserves pin counts')
  remote.live.publish(noteId, liveOnly)
  await delay(150)
  t.is(got.length, 1, 'later frames rejected after demotion')
  await a.memberUpdate({ spaceId, person: b.personId, role: 'editor' })
  await waitFor(async () => (await reader.getPerson(space.view, b.personId)).role === 'editor')
  t.ok(
    await space.live.authorize(remote.myWriter, remote.base.local.keyPair.publicKey),
    'promotion is seen without stale membership cache'
  )
  await space.write('device.remove', { target: remote.myWriter })
  remote.live.publish(noteId, liveOnly)
  await delay(150)
  t.is(got.length, 1, 'removed device rejected although it still holds space key')
  await a.memberRemove({ spaceId, person: viewer.personId })
  vspace.live.publish(noteId, evil)
  await delay(150)
  t.is(got.length, 1, 'removed person cannot inject frames either')
})

test('live: forged, altered, cross-space, malformed, oversized and excessive frames are dropped', async (t) => {
  t.timeout(120000)
  const tn = await testnet(t)
  const a = await make(t, tn)
  const b = await make(t, tn)
  const space = await a.createSharedSpace('Hostile frames')
  const spaceId = space.id
  await join(a, b, spaceId)
  const { folderId } = await a.folderCreate({ spaceId, name: 'F' })
  const { noteId } = await a.noteCreateText({ spaceId, folderId, name: 'N', text: 'base' })
  const params = { spaceId, noteId }
  await waitFor(async () => {
    try {
      return (await b.noteGet(params)).body === 'base'
    } catch {
      return false
    }
  })
  await subscribed(a, b, params)
  await delay(100)
  space._testNote = noteId
  const entry = [...space.live.channels][0]
  const receiver = b.spaces.get(spaceId).live
  const logs = []
  receiver.log = (...args) => logs.push(args)
  const got = events(b, params)
  const buf = await delta(a, params, ' accepted')
  const evil = [
    wire(space, buf, { publicKey: crypto.keyPair().publicKey }),
    wire(space, buf, { altered: true }),
    wire(space, buf, {}, crypto.randomBytes(32)),
    wire(space, buf, { note: 'invalid' }),
    wire(space, b4a.from([255])),
    b4a.alloc(LIVE_MAX_FRAME_BYTES + 1),
    b4a.from([1, 2, 3])
  ]
  for (const frame of evil) entry.send.send(frame)
  await waitFor(() => logs.length >= evil.length)
  t.is(got.length, 0, 'all forged and malformed frames rejected')
  t.ok(logs.some((log) => log[2].reason === 'signature'))
  t.ok(logs.some((log) => log[2].reason === 'invalid-update'))
  t.ok(logs.some((log) => log[2].reason === 'frame-size'))
  t.absent(JSON.stringify(logs).includes('accepted'), 'warnings contain no note content')
  receiver.now = () => 1000
  for (const e of receiver.channels) {
    e.last = 1000
    e.tokens = LIVE_MAX_CHANNEL_FRAMES_PER_SEC
    e.writers.clear()
  }
  let liveFrames = 0
  receiver.on('edit', () => liveFrames++)
  for (let i = 0; i < LIVE_MAX_FRAMES_PER_SEC + 10; i++) entry.send.send(wire(space, buf, { seq: i }))
  await waitFor(() => logs.some((log) => log[2].reason === 'rate-limit'))
  await delay(100)
  t.ok(liveFrames <= LIVE_MAX_FRAMES_PER_SEC, 'excess frames dropped')
  await a.noteUpdateText({ ...params, text: 'durable remains working' })
  await waitFor(async () => (await b.noteGet(params)).body === 'durable remains working')
  t.is((await b.noteGet(params)).body, 'durable remains working', 'durable sync survives hostile frames')
  t.is(receiver.channels.size, 1, 'channel stays open')
})
