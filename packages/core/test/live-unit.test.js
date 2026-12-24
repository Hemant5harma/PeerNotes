const test = require('brittle')
const { Duplex } = require('streamx')
const c = require('compact-encoding')
const sodium = require('sodium-native')
const crypto = require('hypercore-crypto')
const b4a = require('b4a')
const Y = require('yjs')
const Live = require('../lib/live')
const { PeerNotesError } = require('../lib/errors')
const {
  LIVE_PROTOCOL,
  LIVE_MAX_FRAMES_PER_SEC,
  LIVE_MAX_CHANNEL_FRAMES_PER_SEC,
  LIVE_MAX_FRAME_BYTES,
  LIVE_SEEN_MAX
} = require('../lib/constants')

const DK = b4a.alloc(32, 7)
const KEY = b4a.alloc(32, 1)
const NOTE = 'ab'.repeat(16)
const OTHER_NOTE = 'cd'.repeat(16)

function signer() {
  return { writerKey: crypto.randomBytes(32), ...crypto.keyPair() }
}

function update(text = 'hello') {
  const doc = new Y.Doc()
  doc.getText('body').insert(0, text)
  const bytes = Y.encodeStateAsUpdate(doc)
  doc.destroy()
  return b4a.from(bytes)
}

function delay(ms = 20) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor(check) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > 5000) throw new Error('Live test timed out')
    await delay(5)
  }
}

function duplexPair() {
  function make() {
    return new Duplex({
      write(data, cb) {
        this.peer.push(data)
        cb()
      },
      final(cb) {
        this.peer.push(null)
        cb()
      }
    })
  }
  const a = make()
  const b = make()
  a.peer = b
  b.peer = a
  a.on('error', () => {})
  b.on('error', () => {})
  return [a, b]
}

async function pair(t, optsA = {}, optsB = {}) {
  t.timeout(15000)
  const signA = signer()
  const signB = signer()
  const logs = []
  const a = new Live({ discoveryKey: DK, encryptionKey: KEY, signer: signA, authorize: async () => true, ...optsA })
  const b = new Live({
    discoveryKey: DK,
    encryptionKey: KEY,
    signer: signB,
    authorize: async () => true,
    log: (...args) => logs.push(args),
    ...optsB
  })
  const streams = duplexPair()
  t.teardown(() => {
    a.destroy()
    b.destroy()
    for (const stream of streams) stream.destroy()
  })
  b.setOpenNotes([NOTE])
  a.attach(streams[0])
  b.attach(streams[1])
  await waitFor(() => a.channels.size === 1 && b.channels.size === 1)
  const entryA = [...a.channels][0]
  const entryB = [...b.channels][0]
  // Empty subscriptions also consume a token, so wait for both initial frames.
  await waitFor(
    () => entryA.tokens < LIVE_MAX_CHANNEL_FRAMES_PER_SEC && entryB.tokens < LIVE_MAX_CHANNEL_FRAMES_PER_SEC
  )
  return { a, b, signA, signB, entryA, entryB, streams, logs }
}

test('live: temporary ink respects subscriptions, editor authorization, and backpressure independently of edits', async (t) => {
  let allowed = false
  const { a, b, entryA, entryB, logs } = await pair(t, {}, { authorize: async () => allowed })
  const previews = [],
    edits = []
  b.on('preview', (data) => previews.push(data.line))
  b.on('edit', (data) => edits.push(data))
  t.is(a.publishPreview(NOTE, 'ignored'), 0)
  b.setPreviewNotes([NOTE])
  await waitFor(() => a.canPreview(NOTE))
  t.is(a.publishPreview(OTHER_NOTE, 'ignored'), 0)
  t.is(a.publishPreview(NOTE, 'x'.repeat(1025)), 0)
  t.is(a.publishPreview(NOTE, 'denied'), 1)
  await waitFor(() => logs.some((l) => l[2].reason === 'unauthorized'))
  allowed = true
  entryA.mux.drained = false
  t.is(a.publishPreview(NOTE, 'busy'), 0)
  entryA.mux.drained = true
  t.is(a.publishPreview(NOTE, 'draw'), 1)
  await waitFor(() => previews.length === 1)
  t.is(entryB.writers.size, 0, 'no edit tokens consumed')
  t.is(b.seen.size, 0, 'edit deduplication cache unchanged')
  entryB.previewRate.tokens = 0
  entryB.previewRate.last = b.now() + 10000
  a.publishPreview(NOTE, 'over limit')
  t.is(a.publish(NOTE, update()), 1)
  await waitFor(() => edits.length === 1)
  t.alike(previews, ['draw'])
  b.setOpenNotes([])
  await waitFor(() => !a.canPreview(NOTE))
})

test('live: an older peer ignores the preview subscription and still receives edits', async (t) => {
  const { a, b, entryB } = await pair(t)
  // Beta 2 registers just the original Protomux message.
  entryB.channel.messages.length = 1
  const edits = []
  b.on('edit', (msg) => edits.push(msg))
  a.setOpenNotes([NOTE])
  a.setPreviewNotes([NOTE])
  a.publish(NOTE, update())
  await waitFor(() => edits.length === 1)
  t.is(a.publishPreview(NOTE, 'draw'), 0)
  t.is(b.channels.size, 1)
})

function box(plain, encryptionKey = KEY) {
  const key = b4a.alloc(32)
  sodium.crypto_generichash(key, b4a.from('peernotes-live-v1'), encryptionKey)
  const nonce = crypto.randomBytes(24)
  const encrypted = b4a.alloc(plain.byteLength + 16)
  sodium.crypto_secretbox_easy(encrypted, plain, nonce, key)
  return b4a.concat([nonce, encrypted])
}

function edit(sign, overrides = {}, discoveryKey = DK) {
  const msg = {
    note: NOTE,
    writer: sign.writerKey,
    publicKey: sign.publicKey,
    seq: 1,
    update: update(),
    ...overrides
  }
  const message = b4a.concat([
    b4a.from('peernotes/live/1'),
    discoveryKey,
    b4a.from(msg.note, 'hex'),
    msg.writer,
    c.encode(c.uint64, msg.seq),
    crypto.hash(msg.update)
  ])
  msg.sig = crypto.sign(message, sign.secretKey)
  return msg
}

function encodeEdit(msg) {
  return b4a.concat([
    c.encode(c.uint, 1),
    c.encode(c.string, msg.note),
    msg.writer,
    msg.publicKey,
    c.encode(c.uint, msg.seq),
    c.encode(c.buffer, msg.update),
    msg.sig
  ])
}

function encodeSub(notes) {
  return b4a.concat([
    c.encode(c.uint, 0),
    c.encode(c.uint, notes.length),
    ...notes.map((note) => c.encode(c.string, note))
  ])
}

function sendEdit(entry, msg, encryptionKey = KEY) {
  entry.send.send(box(encodeEdit(msg), encryptionKey))
}

function reasonCount(logs, reason) {
  return logs.filter((args) => args[2].reason === reason).length
}

async function topology(t, triangle = false, options = [{}, {}, {}]) {
  t.timeout(15000)
  const peers = options.map(
    (opts) => new Live({ discoveryKey: DK, encryptionKey: KEY, signer: signer(), authorize: async () => true, ...opts })
  )
  const streams = []
  t.teardown(() => {
    for (const peer of peers) peer.destroy()
    for (const stream of streams) stream.destroy()
  })
  for (const peer of peers) peer.setOpenNotes([NOTE])
  async function connect(a, b) {
    const pair = duplexPair()
    streams.push(...pair)
    peers[a].attach(pair[0])
    peers[b].attach(pair[1])
    await waitFor(
      () =>
        [...peers[a].channels].some((e) => e.mux.stream === pair[0] && e.notes.has(NOTE)) &&
        [...peers[b].channels].some((e) => e.mux.stream === pair[1] && e.notes.has(NOTE))
    )
    return [...peers[a].channels].find((e) => e.mux.stream === pair[0])
  }
  const ab = await connect(0, 1)
  const bc = await connect(1, 2)
  if (triangle) await connect(0, 2)
  return { a: peers[0], b: peers[1], third: peers[2], ab, bc }
}

test('live: line topology forwards the exact wire bytes and authorizes the origin once', async function (t) {
  const calls = []
  const { a, b, third, ab, bc } = await topology(t, false, [
    {},
    {},
    {
      authorize: async (writer, publicKey) => {
        calls.push({ writer, publicKey })
        return true
      }
    }
  ])
  const got = [[], [], []]
  for (const [i, peer] of [a, b, third].entries()) peer.on('edit', (msg) => got[i].push(msg))
  const wires = []
  for (const entry of [ab, bc]) {
    const send = entry.send.send
    entry.send.send = (wire) => {
      wires.push(b4a.from(wire))
      return send(wire)
    }
  }
  a.publish(NOTE, update())
  await waitFor(() => got[2].length === 1)
  await delay()
  t.alike(
    got.map((msgs) => msgs.length),
    [0, 1, 1]
  )
  t.alike(wires[1], wires[0], 'forwarder preserves the sealed wire bytes')
  t.alike(calls, [{ writer: b4a.toString(a.signer.writerKey, 'hex'), publicKey: a.signer.publicKey }])
  t.is(a.channels.size, 1, 'A and C have no direct connection')
})

test('live: triangle suppresses simultaneous duplicates and stops forwarding loops', async function (t) {
  const logs = []
  const opts = () => ({
    authorize: async () => {
      await delay()
      return true
    },
    log: (...args) => logs.push(args)
  })
  const { a, b, third } = await topology(t, true, [opts(), opts(), opts()])
  const got = [0, 0, 0]
  let sends = 0
  for (const [i, peer] of [a, b, third].entries()) {
    peer.on('edit', () => got[i]++)
    for (const entry of peer.channels) {
      const send = entry.send.send
      entry.send.send = (wire) => {
        sends++
        return send(wire)
      }
    }
  }
  a.publish(NOTE, update())
  await waitFor(() => got[1] === 1 && got[2] === 1)
  await delay(100)
  t.alike(got, [0, 1, 1], 'each receiver emits once and origin ignores echoes')
  t.is(sends, 4, 'two original sends and one forward per receiver')
  const settled = sends
  await delay(100)
  t.is(sends, settled, 'no continuing loop')
  t.is(logs.length, 0, 'duplicates are silent')
})

test('live: forwarding follows the last subscription even without a local open note', async function (t) {
  const { a, b, third, ab, bc } = await topology(t)
  third.setOpenNotes([])
  b.setOpenNotes([])
  await waitFor(() => bc.notes.size === 0 && ab.notes.size === 0)
  let sends = 0
  const send = bc.send.send
  bc.send.send = (wire) => {
    sends++
    return send(wire)
  }
  const got = []
  third.on('edit', (msg) => got.push(msg))
  // Simulate an in-flight frame after B closed its note.
  sendEdit(ab, edit(a.signer))
  await delay(50)
  t.is(sends, 0, 'no forward to an unsubscribed channel')
  third.setOpenNotes([NOTE])
  await waitFor(() => bc.notes.has(NOTE))
  sendEdit(ab, edit(a.signer, { seq: 2 }))
  await waitFor(() => got.length === 1)
  t.is(b.openNotes.length, 0, 'local subscription does not gate accepted frames')
  t.is(sends, 1)
})

test('live: rejected origin frames are not forwarded or remembered', async function (t) {
  let allowed = false
  const logs = []
  const { a, b, third, ab, bc } = await topology(t, false, [
    {},
    {
      authorize: async (writer) => allowed && writer === b4a.toString(a.signer.writerKey, 'hex'),
      log: (...args) => logs.push(args)
    },
    {}
  ])
  let sends = 0
  const send = bc.send.send
  bc.send.send = (wire) => {
    sends++
    return send(wire)
  }
  const got = []
  third.on('edit', (msg) => got.push(msg))
  const msg = edit(a.signer)
  sendEdit(ab, msg)
  await waitFor(() => reasonCount(logs, 'unauthorized') === 1)
  t.is(sends, 0)
  t.is(got.length, 0)
  allowed = true
  sendEdit(ab, { ...msg, update: update('forged duplicate') })
  await waitFor(() => reasonCount(logs, 'signature') === 1)
  t.is(sends, 0, 'invalid signature is not forwarded')
  sendEdit(ab, msg)
  await waitFor(() => got.length === 1)
  t.is(sends, 1, 'rejected copies cannot poison the seen set')
  t.is(b.channels.size, 2)
})

test('live: subscribed peer receives a signed edit with distinct writer and signer keys', async function (t) {
  const calls = []
  const { a, b, signA, entryA } = await pair(
    t,
    {},
    {
      authorize: async (writer, publicKey) => {
        calls.push({ writer, publicKey })
        return true
      }
    }
  )
  await waitFor(() => entryA.notes.has(NOTE))
  const got = []
  b.on('edit', (msg) => got.push(msg))
  const bytes = update('live typing')
  t.absent(b4a.equals(signA.writerKey, signA.publicKey), 'manifest hash differs from Ed25519 key')
  t.is(a.publish(NOTE, bytes), 1, 'one subscribed peer sent to')
  await waitFor(() => got.length === 1)
  t.alike(got[0], { noteId: NOTE, update: bytes, writer: b4a.toString(signA.writerKey, 'hex') })
  t.alike(calls, [{ writer: b4a.toString(signA.writerKey, 'hex'), publicKey: signA.publicKey }])
})

test('live: subscriptions replace routing and unopened notes receive nothing', async function (t) {
  const { a, b, entryA } = await pair(t)
  await waitFor(() => entryA.notes.has(NOTE))
  const got = []
  b.on('edit', (msg) => got.push(msg))
  const bytes = update()
  const seq = a.seq
  t.is(a.publish(OTHER_NOTE, bytes), 0, 'unsubscribed note is not sent')
  t.is(a.seq, seq, 'an unsubscribed edit does not generate a signed frame')
  b.setOpenNotes([OTHER_NOTE])
  await waitFor(() => entryA.notes.has(OTHER_NOTE) && !entryA.notes.has(NOTE))
  t.is(a.publish(NOTE, bytes), 0, 'previous subscription is removed')
  t.is(a.publish(OTHER_NOTE, bytes), 1)
  t.is(a.seq, seq + 1, 'only the subscribed edit consumed a sequence')
  await waitFor(() => got.length === 1)
  t.is(got[0].noteId, OTHER_NOTE)
  b.setOpenNotes([])
  await waitFor(() => entryA.notes.size === 0)
  t.is(a.publish(OTHER_NOTE, bytes), 0, 'empty subscription closes routing')
  t.is(a.seq, seq + 1)
  await delay()
  t.is(got.length, 1, 'no unsolicited edits')
})

test('live: routing is tracked independently per connection', async function (t) {
  const { a, b, entryA } = await pair(t)
  const third = new Live({ discoveryKey: DK, encryptionKey: KEY, signer: signer(), authorize: async () => true })
  const streams = duplexPair()
  t.teardown(() => {
    third.destroy()
    for (const stream of streams) stream.destroy()
  })
  third.setOpenNotes([OTHER_NOTE])
  a.attach(streams[0])
  third.attach(streams[1])
  await waitFor(() => a.channels.size === 2 && [...a.channels].some((entry) => entry.notes.has(OTHER_NOTE)))
  await waitFor(() => entryA.notes.has(NOTE))
  const received = []
  b.on('edit', () => received.push('b'))
  third.on('edit', () => received.push('third'))
  t.is(a.publish(NOTE, update()), 1)
  await waitFor(() => received.length === 1)
  t.alike(received, ['b'])
  b.setOpenNotes([NOTE, OTHER_NOTE])
  await waitFor(() => entryA.notes.has(OTHER_NOTE))
  t.is(a.publish(OTHER_NOTE, update()), 2)
  await waitFor(() => received.length === 3)
  t.alike(received.slice(1).sort(), ['b', 'third'])
})

test('live: wrong encryption key cannot read subscriptions or inject edits', async function (t) {
  const wrongKey = b4a.alloc(32, 2)
  const aLogs = []
  const { a, b, signA, signB, entryA, entryB, logs } = await pair(
    t,
    {
      log: (...args) => aLogs.push(args)
    },
    { encryptionKey: wrongKey }
  )
  const got = []
  a.on('edit', (msg) => got.push(msg))
  b.on('edit', (msg) => got.push(msg))
  t.is(entryA.notes.size, 0, 'cannot read other-key subscription')
  t.is(a.publish(NOTE, update()), 0)
  sendEdit(entryA, edit(signA))
  sendEdit(entryB, edit(signB), wrongKey)
  await waitFor(() => reasonCount(logs, 'unseal') >= 2 && reasonCount(aLogs, 'unseal') >= 2)
  t.is(got.length, 0, 'neither peer reads an edit')
  t.is(a.channels.size, 1, 'key mismatch does not close channel')
  t.is(b.channels.size, 1)
})

test('live: signatures bind update, space, note, writer and sequence', async function (t) {
  let authorizations = 0
  const { b, signA, entryA, logs } = await pair(
    t,
    {},
    {
      authorize: async () => {
        authorizations++
        return true
      }
    }
  )
  const got = []
  b.on('edit', (msg) => got.push(msg))
  const valid = edit(signA)
  const invalid = [
    { ...valid, sig: b4a.alloc(64) },
    { ...valid, update: update('altered') },
    edit(signA, {}, b4a.alloc(32, 9)),
    { ...valid, note: OTHER_NOTE },
    { ...valid, writer: crypto.randomBytes(32) },
    { ...valid, seq: valid.seq + 1 },
    { ...valid, publicKey: signer().publicKey }
  ]
  for (const msg of invalid) sendEdit(entryA, msg)
  await waitFor(() => reasonCount(logs, 'signature') === invalid.length)
  t.is(got.length, 0)
  t.is(authorizations, 0, 'bad signatures never reach authorization')
  sendEdit(entryA, valid)
  await waitFor(() => got.length === 1)
  t.is(authorizations, 1, 'independently encoded signature is accepted')
})

test('live: authorization is checked on every edit and callback errors are contained', async function (t) {
  let allowed = false
  let fail = false
  let calls = 0
  const { a, b, entryA, logs } = await pair(
    t,
    {},
    {
      authorize: async () => {
        calls++
        if (fail) throw new Error('private callback detail')
        return allowed
      }
    }
  )
  await waitFor(() => entryA.notes.has(NOTE))
  const got = []
  b.on('edit', (msg) => got.push(msg))
  a.publish(NOTE, update())
  await waitFor(() => reasonCount(logs, 'unauthorized') === 1)
  t.is(got.length, 0, 'viewer or removed writer is rejected')
  allowed = true
  a.publish(NOTE, update())
  await waitFor(() => got.length === 1)
  allowed = false
  a.publish(NOTE, update())
  await waitFor(() => reasonCount(logs, 'unauthorized') === 2)
  t.is(got.length, 1, 'demotion is not hidden by a positive cache')
  fail = true
  a.publish(NOTE, update())
  await waitFor(() => reasonCount(logs, 'authorization-error') === 1)
  fail = false
  allowed = true
  a.publish(NOTE, update())
  await waitFor(() => got.length === 2)
  t.is(calls, 5)
  t.ok(
    logs.every(
      ([level, event, details]) =>
        level === 'warn' && event === 'live-frame-dropped' && Object.keys(details).join() === 'reason'
    ),
    'warnings expose only a reason'
  )
})

test('live: oversized and malformed frames leave the channel usable', async function (t) {
  const { a, b, signA, entryA, logs } = await pair(t)
  const got = []
  b.on('edit', (msg) => got.push(msg))
  entryA.send.send(b4a.alloc(LIVE_MAX_FRAME_BYTES + 1))
  entryA.send.send(b4a.alloc(5))
  entryA.send.send(box(b4a.from([255])))
  entryA.send.send(box(c.encode(c.uint, 2)))
  entryA.send.send(box(encodeEdit(edit(signA)).subarray(0, 50)))
  entryA.send.send(box(b4a.concat([encodeEdit(edit(signA)), b4a.from([0])])))
  sendEdit(entryA, { ...edit(signA), note: 'zz' })
  sendEdit(entryA, { ...edit(signA), note: NOTE.toUpperCase() })
  sendEdit(entryA, edit(signA, { update: b4a.from([255]) }))
  await waitFor(() => logs.length === 9)
  t.is(got.length, 0, 'all invalid frames are dropped')
  t.is(reasonCount(logs, 'frame-size'), 1)
  t.is(reasonCount(logs, 'decode'), 3)
  t.is(reasonCount(logs, 'note-id'), 2)
  t.is(reasonCount(logs, 'invalid-update'), 1)
  t.is(a.channels.size, 1)
  t.is(b.channels.size, 1)
  t.is(a.publish(NOTE, update('still usable')), 1)
  await waitFor(() => got.length === 1)
  t.pass('subsequent valid frame arrives over the same channel')
})

test('live: malformed outer buffer envelope does not close the channel', async function (t) {
  const { a, b, entryA, streams, logs } = await pair(t)
  const got = []
  b.on('edit', (msg) => got.push(msg))
  // Send as the existing wire message, with a truncated compact buffer length.
  streams[0].write(
    b4a.concat([c.encode(c.uint, entryA.channel._localId), c.encode(c.uint, entryA.send.type), b4a.from([255])])
  )
  await waitFor(() => reasonCount(logs, 'malformed-frame') === 1)
  t.is(b.channels.size, 1)
  a.publish(NOTE, update())
  await waitFor(() => got.length === 1)
  t.pass('a valid frame still arrives')
})

test('live: publish counts a peer when its stream signals backpressure', async function (t) {
  const { a, b, entryA } = await pair(t)
  await waitFor(() => entryA.notes.has(NOTE))
  const got = []
  b.on('edit', (msg) => got.push(msg))
  const send = entryA.send.send
  entryA.send.send = (wire) => {
    send(wire)
    return false
  }
  t.is(a.publish(NOTE, update()), 1, 'backpressure does not mean the frame was skipped')
  await waitFor(() => got.length === 1)
  t.is(got.length, 1)
})

test('live: invalid subscriptions do not replace the last valid set', async function (t) {
  const { a, b, entryA, entryB } = await pair(t)
  const warnings = []
  a.log = (...args) => warnings.push(args)
  entryB.send.send(box(encodeSub(['invalid'])))
  entryB.send.send(box(encodeSub(Array(65).fill(NOTE))))
  entryB.send.send(box(b4a.concat([c.encode(c.uint, 0), c.encode(c.uint, Number.MAX_SAFE_INTEGER)])))
  await waitFor(() => warnings.length === 3)
  t.ok(entryA.notes.has(NOTE), 'last valid subscription survives invalid replacements')
  const notes = Array.from({ length: 64 }, (_, n) => n.toString(16).padStart(32, '0'))
  b.setOpenNotes(notes)
  await waitFor(() => entryA.notes.size === 64)
  t.alike([...entryA.notes], notes, '64 note ids are supported')
  b.setOpenNotes([NOTE, NOTE])
  await waitFor(() => entryA.notes.size === 1 && entryA.notes.has(NOTE))
  t.is(a.publish(NOTE, update()), 1, 'duplicate ids do not duplicate delivery')
})

test('live: token bucket drops excess and warns at most once per second', async function (t) {
  const { b, signA, entryA, entryB, logs } = await pair(t)
  let now = 1000
  b.now = () => now
  entryB.last = now
  entryB.tokens = LIVE_MAX_CHANNEL_FRAMES_PER_SEC
  entryB.writers.clear()
  const got = []
  b.on('edit', (msg) => got.push(msg))
  const bytes = update()
  let seq = 0
  const send = () => sendEdit(entryA, edit(signA, { seq: seq++, update: bytes }))
  for (let i = 0; i < LIVE_MAX_FRAMES_PER_SEC + 10; i++) send()
  await waitFor(() => got.length === LIVE_MAX_FRAMES_PER_SEC && reasonCount(logs, 'rate-limit') === 1)
  t.is(got.length, LIVE_MAX_FRAMES_PER_SEC, 'burst capped at configured limit')
  for (let i = 0; i < 10; i++) send()
  await delay()
  t.is(reasonCount(logs, 'rate-limit'), 1, 'same-second warnings are suppressed')
  t.is(got.length, LIVE_MAX_FRAMES_PER_SEC)
  now += 500
  for (let i = 0; i < LIVE_MAX_FRAMES_PER_SEC; i++) send()
  await waitFor(() => got.length === LIVE_MAX_FRAMES_PER_SEC * 1.5)
  t.is(reasonCount(logs, 'rate-limit'), 1, 'half-second refill does not reset warning throttle')
  now += 500
  for (let i = 0; i < LIVE_MAX_FRAMES_PER_SEC; i++) send()
  await waitFor(() => reasonCount(logs, 'rate-limit') === 2 && got.length === LIVE_MAX_FRAMES_PER_SEC * 2)
  t.is(got.length, LIVE_MAX_FRAMES_PER_SEC * 2, 'continuous refill restores capacity')
  t.is(b.channels.size, 1, 'excess traffic leaves channel open')
})

test('live: forwarded writers have independent rate buckets on one channel', async function (t) {
  const { a, b, signA, entryA, entryB, logs } = await pair(t)
  b.now = () => 1000
  entryB.last = 1000
  entryB.tokens = LIVE_MAX_CHANNEL_FRAMES_PER_SEC
  const origin = signer()
  const bytes = update()
  const got = []
  b.on('edit', (msg) => got.push(msg.writer))
  // A relays another origin's flood and then sends its own edit on that channel.
  for (let i = 0; i < LIVE_MAX_FRAMES_PER_SEC + 10; i++) sendEdit(entryA, edit(origin, { seq: i, update: bytes }))
  a.publish(NOTE, bytes)
  await waitFor(() => got.length === LIVE_MAX_FRAMES_PER_SEC + 1)
  t.is(got.filter((writer) => writer === b4a.toString(origin.writerKey, 'hex')).length, LIVE_MAX_FRAMES_PER_SEC)
  t.is(
    got.filter((writer) => writer === b4a.toString(signA.writerKey, 'hex')).length,
    1,
    'second writer survives the flood'
  )
  t.is(reasonCount(logs, 'rate-limit'), 1)
})

test('live: channel bucket limits aggregate traffic before unsealing', async function (t) {
  const { b, entryA, entryB, logs } = await pair(t)
  let now = 1000
  b.now = () => now
  entryB.last = now
  entryB.tokens = LIVE_MAX_CHANNEL_FRAMES_PER_SEC
  for (let i = 0; i < LIVE_MAX_CHANNEL_FRAMES_PER_SEC + 10; i++) entryA.send.send(b4a.alloc(5))
  await waitFor(() => reasonCount(logs, 'rate-limit') === 1)
  t.is(reasonCount(logs, 'unseal'), LIVE_MAX_CHANNEL_FRAMES_PER_SEC, 'only the channel budget is unsealed')
  now += 1000
  entryA.send.send(b4a.alloc(5))
  await waitFor(() => reasonCount(logs, 'unseal') === LIVE_MAX_CHANNEL_FRAMES_PER_SEC + 1)
  t.is(b.channels.size, 1)
})

test('live: duplicates bypass verification and exhausted writer buckets silently', async function (t) {
  let calls = 0
  const { b, signA, signB, entryA, entryB, logs } = await pair(
    t,
    {},
    {
      authorize: async () => {
        calls++
        return true
      }
    }
  )
  b.now = () => 1000
  entryB.last = 1000
  entryB.tokens = LIVE_MAX_CHANNEL_FRAMES_PER_SEC
  const msg = edit(signA)
  let got = 0
  b.on('edit', () => got++)
  sendEdit(entryA, { ...msg, update: update('forged first') })
  await waitFor(() => reasonCount(logs, 'signature') === 1)
  sendEdit(entryA, msg)
  await waitFor(() => got === 1)
  entryB.writers.get(b4a.toString(signA.writerKey, 'hex')).tokens = 0
  const count = logs.length
  for (let i = 0; i < LIVE_MAX_FRAMES_PER_SEC + 10; i++) sendEdit(entryA, msg)
  sendEdit(entryA, { ...msg, update: update('forged after acceptance') })
  sendEdit(entryA, edit(signB))
  await delay(50)
  t.is(got, 1)
  t.is(calls, 1, 'seen and own-writer frames skip authorization')
  t.is(logs.length, count, 'seen frames do not log signature or rate warnings')
})

test('live: seen LRU is bounded, refreshed on duplicates, and cleared on destroy', async function (t) {
  const { a, b, signA, signB, entryA, entryB } = await pair(t)
  a.setOpenNotes([NOTE])
  await waitFor(() => entryB.notes.has(NOTE))
  // Exercise the publication cache without flooding the receiver's rate limiter.
  b._send = () => true
  const bytes = update()
  const msg = edit(signA, { update: bytes })
  const id = b4a.toString(crypto.hash(msg.sig), 'hex')
  sendEdit(entryA, msg)
  await waitFor(() => b.seen.has(id))
  b.publish(NOTE, bytes)
  const ownId = [...b.seen.keys()][1]
  sendEdit(entryA, msg)
  await waitFor(() => [...b.seen.keys()][1] === id)
  for (let i = 0; i < LIVE_SEEN_MAX - 1; i++) b.publish(NOTE, bytes)
  t.is(b.seen.size, LIVE_SEEN_MAX)
  t.absent(b.seen.has(ownId), 'least recently used frame was evicted')
  t.ok(b.seen.has(id), 'duplicate refreshed the older frame')
  b.publish(NOTE, bytes)
  t.absent(b.seen.has(id), 'oldest remaining frame is eventually evicted')
  let got = 0
  b.on('edit', () => got++)
  sendEdit(entryA, edit(signB))
  await delay()
  t.is(got, 0, 'own writer is rejected even without a matching seen id')
  b.destroy()
  t.is(b.seen.size, 0)
})

test('live: caller validation uses PeerNotesError and includes encrypted frame overhead', function (t) {
  const sign = signer()
  const options = { discoveryKey: DK, encryptionKey: KEY, signer: sign, authorize: async () => true }
  function invalid(fn) {
    try {
      fn()
      t.fail('expected invalid caller input')
    } catch (err) {
      t.ok(err instanceof PeerNotesError)
      t.is(err.code, 'INVALID_INPUT')
    }
  }
  invalid(() => new Live())
  invalid(() => new Live(null))
  invalid(() => new Live({ ...options, discoveryKey: b4a.alloc(31) }))
  invalid(() => new Live({ ...options, encryptionKey: null }))
  invalid(() => new Live({ ...options, signer: { ...sign, secretKey: b4a.alloc(32) } }))
  invalid(() => new Live({ ...options, authorize: null }))
  const live = new Live(options)
  t.teardown(() => live.destroy())
  invalid(() => live.attach(null))
  invalid(() => live.setOpenNotes(null))
  invalid(() => live.setOpenNotes(Array(1)))
  invalid(() => live.setOpenNotes(Array(65).fill(NOTE)))
  invalid(() => live.setOpenNotes([NOTE.toUpperCase()]))
  invalid(() => live.publish('bad', update()))
  invalid(() => live.publish(NOTE, 'not a buffer'))
  invalid(() => live.publish(NOTE, b4a.alloc(LIVE_MAX_FRAME_BYTES + 1)))
  invalid(() => live.publish(NOTE, b4a.alloc(LIVE_MAX_FRAME_BYTES)))
  t.is(live.publish(NOTE, update()), 0, 'no peers is a valid no-op')
  t.is(live.seen.size, 0, 'no signed frame was cached')
})

test('live: destroy closes open and pending channels and unregisters pairing', async function (t) {
  const { a, b, streams } = await pair(t)
  const mux = [...a.muxes.keys()][0]
  const closeListeners = streams[0].listenerCount('close')
  a.attach(streams[0])
  t.is(a.entries.size, 1, 'repeated attach creates one channel')
  a.destroy()
  a.destroy()
  await waitFor(() => b.channels.size === 0)
  t.is(a.channels.size, 0)
  t.is(a.entries.size, 0)
  t.is(a.muxes.size, 0)
  t.is(streams[0].listenerCount('close'), closeListeners - 1, 'connection listener removed')
  t.absent(mux._notify.has(LIVE_PROTOCOL + '##' + b4a.toString(DK, 'hex')), 'pair callback removed')
  t.is(a.publish(NOTE, update()), 0)
  a.attach(streams[0])
  t.is(a.entries.size, 0, 'destroyed instance cannot attach')

  const pending = new Live({ discoveryKey: DK, encryptionKey: KEY, signer: signer(), authorize: async () => true })
  const pendingStreams = duplexPair()
  t.teardown(() => {
    pending.destroy()
    for (const stream of pendingStreams) stream.destroy()
  })
  pending.attach(pendingStreams[0])
  const channel = [...pending.entries][0].channel
  t.is(pending.channels.size, 0, 'remote has not opened yet')
  pending.destroy()
  t.ok(channel.closed, 'pending channel closed')
  t.is(pending.entries.size, 0)
})

test('live: destroy while authorization is pending prevents late edit events', async function (t) {
  let authorize
  const pending = new Promise((resolve) => {
    authorize = resolve
  })
  let started = false
  const { a, b, entryA } = await pair(
    t,
    {},
    {
      authorize: () => {
        started = true
        return pending
      }
    }
  )
  await waitFor(() => entryA.notes.has(NOTE))
  let emitted = 0
  b.on('edit', () => emitted++)
  a.publish(NOTE, update())
  await waitFor(() => started)
  b.destroy()
  // Register after destroy too, so removing old listeners cannot mask an emission.
  b.on('edit', () => emitted++)
  authorize(true)
  await delay()
  t.is(emitted, 0)
  t.is(b.channels.size, 0)
})
