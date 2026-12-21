const test = require('brittle')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const Hyperswarm = require('hyperswarm')
const Protomux = require('protomux')
const c = require('compact-encoding')
const pake = require('../lib/pake')
const { CODE_PROTOCOL } = require('../lib/constants')
const tmp = require('test-tmp')
const SpacesCore = require('../lib/core')
const { link: linkHelpers } = require('../index')
const { testnet, waitFor } = require('./helpers')

// Device linking with an 8-digit code (typed or scanned as a QR).
// Mirrors the v1 link tests in core.integration.test.js, keyed on spaces.

// attach a no-op handler so an early rejection is never an unhandled rejection
function guard(promise) {
  promise.catch(() => {})
  return promise
}

function collectEvents(core, name) {
  const out = []
  core.on('event', (n, data) => {
    if (n === name) out.push(data)
  })
  return out
}

async function makeSpaces(t, tn, opts = {}) {
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap, ...opts })
  await core.open()
  t.teardown(() => core.close())
  return core
}

test('link happy path: code join with approval, note syncs to joiner', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const a = await makeSpaces(t, tn)
  const b = await makeSpaces(t, tn)

  const shared = await a.createSharedSpace('Team')
  const spaceId = shared.id

  const lnk = await a.linkCreate({ spaceId, role: 'editor' })
  t.ok(/^\d{4} \d{4}$/.test(lnk.code), 'formatted 8-digit code')
  t.absent('qr' in lnk, 'no QR bearer token')
  t.absent('invite' in lnk, 'no invite bearer token')
  t.ok(lnk.linkId, 'linkId returned')
  t.ok(lnk.expires > Date.now(), 'expiry in the future')
  t.is(lnk.role, 'editor')

  const requests = collectEvents(a, 'link.request')
  const ended = collectEvents(a, 'link.ended')
  const progress = collectEvents(b, 'join.progress')

  const joining = guard(b.joinWithCode({ code: lnk.code }))

  await waitFor(() => requests.length > 0, 60000)
  t.is(requests[0].spaceId, spaceId, 'request carries the spaceId')
  t.is(requests[0].linkId, lnk.linkId, 'request carries the linkId')
  t.ok(requests[0].requestId, 'request carries a requestId')
  t.is(requests[0].deviceLabel, 'Unknown device', 'joiner device label')
  t.ok(
    progress.some((p) => p.stage === 'finding-code'),
    'finding-code progress emitted'
  )

  await a.linkRespond({ linkId: lnk.linkId, requestId: requests[0].requestId, allow: true })

  const joined = await joining
  t.is(joined.spaceId, spaceId, 'joiner resolved with the spaceId')

  await waitFor(() => b.spaces.get(spaceId).writable, 60000)
  t.ok(b.spaces.get(spaceId).writable, 'joiner became writable')
  t.ok(
    progress.some((p) => p.stage === 'waiting-approval'),
    'waiting-approval progress emitted'
  )

  // the invite was claimed by the joiner (single-use)
  const invites = await a.invitesList({ spaceId })
  t.is(invites.length, 1, 'one invite record for the link')
  t.is(invites[0].status, 'used', 'invite claimed by the joiner')

  // a note on A reaches B
  const { folderId } = await a.folderCreate({ spaceId, name: 'Work', order: 'a0' })
  const { noteId } = await a.noteCreateText({ spaceId, folderId, name: 'From A', order: 'a0', text: 'hello from A' })
  // the note entry can land a moment before its body update, so wait for the body
  await waitFor(async () => {
    const notes = await b.notesList({ spaceId })
    if (!notes.some((n) => n.noteId === noteId)) return false
    return (await b.noteGet({ spaceId, noteId })).body === 'hello from A'
  }, 60000)
  const note = await b.noteGet({ spaceId, noteId })
  t.is(note.body, 'hello from A', 'note body reached the joiner')

  // the link ends as used (single-use semantics)
  await waitFor(() => ended.length > 0, 10000)
  t.is(ended[0].reason, 'used', 'link ended as used')
  t.is(ended[0].linkId, lnk.linkId)
})

test('link result contains only the approved code metadata', async function (t) {
  t.timeout(60000)
  const tn = await testnet(t)
  const a = await makeSpaces(t, tn)

  const shared = await a.createSharedSpace('Scan')
  const spaceId = shared.id

  const lnk = await a.linkCreate({ spaceId, role: 'editor' })

  t.alike(Object.keys(lnk).sort(), ['code', 'expires', 'linkId', 'role'])
  t.absent('qr' in lnk, 'no QR payload')
  t.absent('invite' in lnk, 'no invite text')
  t.ok(a.links.get(lnk.linkId).inviteText.startsWith('peernotes1:'), 'invite stays on the internal link')
})

test('link wrong code: CODE_NOT_FOUND, malformed code: INVALID_CODE', async function (t) {
  t.timeout(60000)
  const tn = await testnet(t)
  const b = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap, codeFindTimeoutMs: 500 })
  await b.open()
  t.teardown(() => b.close())

  let err
  try {
    await b.joinWithCode({ code: linkHelpers.newCode() })
  } catch (e) {
    err = e
  }
  t.ok(err, 'join rejected')
  t.is(err.code, 'CODE_NOT_FOUND')

  // malformed code is rejected immediately
  let err2
  try {
    await b.joinWithCode({ code: '12' })
  } catch (e) {
    err2 = e
  }
  t.ok(err2, 'malformed code rejected')
  t.is(err2.code, 'INVALID_CODE')
})

test('link deny: JOIN_DENIED, then the same code works when allowed', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const a = await makeSpaces(t, tn)
  const b = await makeSpaces(t, tn)

  const shared = await a.createSharedSpace('Deny Allow')
  const spaceId = shared.id

  const lnk = await a.linkCreate({ spaceId, role: 'editor' })

  const requests = collectEvents(a, 'link.request')

  const p1 = guard(b.joinWithCode({ code: lnk.code }))
  await waitFor(() => requests.length === 1, 60000)
  await a.linkRespond({ linkId: lnk.linkId, requestId: requests[0].requestId, allow: false })

  let err
  try {
    await p1
  } catch (e) {
    err = e
  }
  t.ok(err, 'first attempt rejected')
  t.is(err.code, 'JOIN_DENIED')

  requests.length = 0
  const p2 = guard(b.joinWithCode({ code: lnk.code.replace(' ', '  ') }))
  await waitFor(() => requests.length === 1, 60000)
  await a.linkRespond({ linkId: lnk.linkId, requestId: requests[0].requestId, allow: true })

  const joined = await p2
  t.is(joined.spaceId, spaceId, 'second attempt joined')
  await waitFor(() => b.spaces.get(spaceId).writable, 60000)
  t.ok(b.spaces.get(spaceId).writable, 'second attempt became writable')
})

test('link cancel: joiner fails and the invite is revoked', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const a = await makeSpaces(t, tn)
  const b = await makeSpaces(t, tn, { codeFindTimeoutMs: 2000 })

  const shared = await a.createSharedSpace('Cancelled')
  const spaceId = shared.id

  const lnk = await a.linkCreate({ spaceId, role: 'editor' })

  const requests = collectEvents(a, 'link.request')
  const ended = collectEvents(a, 'link.ended')

  const joining = guard(b.joinWithCode({ code: lnk.code }))
  await waitFor(() => requests.length === 1, 60000)

  await a.linkCancel({ linkId: lnk.linkId })

  let err
  try {
    await joining
  } catch (e) {
    err = e
  }
  t.ok(err, 'joiner failed after cancel')
  t.ok(err.code === 'JOIN_DENIED' || err.code === 'CODE_NOT_FOUND', 'joiner error is a deny or not-found')

  await waitFor(() => ended.length > 0, 10000)
  t.is(ended[0].reason, 'cancelled', 'link ended as cancelled')
  t.is(ended[0].linkId, lnk.linkId)

  const invites = await a.invitesList({ spaceId })
  t.is(invites.length, 1, 'one invite record for the link')
  t.is(invites[0].status, 'revoked', 'cancel revoked the invite')
})

// ---- secure code pairing (CPace key exchange, bucket topic) ----

test('link topic: bucket of the first 3 digits only', function (t) {
  t.alike(linkHelpers.codeTopic('12345678'), linkHelpers.codeTopic('12399999'), 'same first 3 digits share the topic')
  t.unlike(linkHelpers.codeTopic('12345678'), linkHelpers.codeTopic('99945678'), 'different first 3 digits differ')
  t.is(linkHelpers.codeBucket('12345678'), '123')
})

// A raw Hyperswarm peer on a code topic that speaks (parts of) the code protocol.
// `pakeCode` is the code it runs the key exchange with (null: no exchange at all).
// `closeAfterTag`: never send our confirm; close the channel once the other side's tag arrives.
async function fakePeer(t, tn, { topicCode, pakeCode, server, onMessage, onOpen, closeAfterTag }) {
  const topic = linkHelpers.codeTopic(topicCode)
  const swarm = new Hyperswarm({ bootstrap: tn.bootstrap })
  const peer = { received: [], confirmed: false, closed: false, send: null }
  swarm.on('connection', (conn) => {
    conn.on('error', () => {})
    const mux = Protomux.from(conn)
    let p = null
    let fin = null
    const channel = mux.createChannel({
      protocol: CODE_PROTOCOL,
      id: topic,
      onopen: () => {
        if (pakeCode) {
          p = pake.start(pakeCode, conn.handshakeHash, conn.isInitiator)
          msg.send({ v: 2, t: 'pake', y: pake.encodeShare(p.share) })
        }
        if (onOpen) onOpen(peer)
      },
      onclose: () => {
        peer.closed = true
      }
    })
    if (channel === null) return
    const msg = channel.addMessage({
      encoding: c.json,
      onmessage: (m) => {
        peer.received.push(m)
        if (pakeCode && m.t === 'pake' && p) {
          fin = p.finish(pake.decodeShare(m.y))
          if (!closeAfterTag) msg.send({ v: 2, t: 'confirm', tag: pake.encodeShare(fin.tag) })
        } else if (pakeCode && m.t === 'confirm' && fin) {
          peer.tagReceived = true
          if (closeAfterTag) return channel.close()
          peer.confirmed = fin.verify(pake.decodeShare(m.tag))
        } else if (onMessage) {
          onMessage(peer, m)
        }
      }
    })
    peer.send = (m) => {
      try {
        msg.send(m)
      } catch {
        // The test helper tolerates a send racing peer closure.
      }
    }
    channel.open()
  })
  const disc = swarm.join(topic, server ? { server: true, client: false } : { client: true, server: false })
  await disc.flushed()
  t.teardown(() => swarm.destroy())
  return peer
}

async function settle(fn, ms = 20000) {
  try {
    await waitFor(fn, ms)
  } catch {
    return false
  }
  return true
}

function pending(promise) {
  const st = { settled: false, value: undefined, error: undefined }
  promise.then(
    (v) => {
      st.settled = true
      st.value = v
    },
    (e) => {
      st.settled = true
      st.error = e
    }
  )
  return st
}

test('code join finds an inviter that announces late', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const b = await makeSpaces(t, tn)
  const joining = pending(guard(b.accountLinkJoin({ code: '12345678' })))

  await new Promise((resolve) => setTimeout(resolve, 12000))
  const fake = await fakePeer(t, tn, {
    topicCode: '12345678',
    pakeCode: '12345678',
    server: true
  })

  t.ok(await settle(() => fake.received.some((m) => m.t === 'hello')), 'joiner sent hello after the late announcement')
  t.ok(fake.confirmed, 'exchange confirmed with the right code')

  t.is(b._join.refreshTimer, null, 'refresh timer cleared after code confirmation')

  await b.joinCancel()
  await settle(() => joining.settled)
  t.is(joining.error && joining.error.code, 'JOIN_CANCELLED')
})

test('code join stops looking after cancel', async function (t) {
  t.timeout(60000)
  const tn = await testnet(t)
  const b = await makeSpaces(t, tn, { codeFindRefreshMs: 200 })
  let refreshes = 0
  const join = b.swarm.join.bind(b.swarm)
  b.swarm.join = (...args) => {
    const discovery = join(...args)
    const refresh = discovery.refresh.bind(discovery)
    discovery.refresh = (...args) => {
      refreshes++
      return refresh(...args)
    }
    return discovery
  }
  const joining = pending(guard(b.accountLinkJoin({ code: '12345678' })))

  t.ok(await settle(() => refreshes > 0, 5000), 'joiner refreshed its lookup')
  const state = b._join
  await b.joinCancel()
  await settle(() => joining.settled)
  t.is(joining.error && joining.error.code, 'JOIN_CANCELLED')
  t.is(state.refreshTimer, null, 'refresh timer cleared on cancel')
  const afterCancel = refreshes
  await new Promise((resolve) => setTimeout(resolve, 1000))
  t.is(refreshes, afterCancel, 'no further refresh calls after cancel')
})

test('secure pairing: impostor inviter without the code cannot make a fresh device adopt its account', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const b = await makeSpaces(t, tn, { codeFindTimeoutMs: 60000 })
  await b.ensurePersonalSpace()
  const before = b.personId
  const attackerSeed = b4a.toString(crypto.randomBytes(32), 'hex')
  const evil = { v: 2, t: 'invite', invite: 'peernotes1:aaaa', account: { seed: attackerSeed } }

  // unsolicited invite, no exchange at all
  const p1 = await fakePeer(t, tn, {
    topicCode: '12345678',
    pakeCode: null,
    server: true,
    onOpen: (p) => {
      p.send(evil)
      p.send({ v: 1, t: 'invite', invite: 'peernotes1:aaaa', account: { seed: attackerSeed } })
    }
  })
  // runs the exchange with the wrong code, then sends wait + invite anyway
  const p2 = await fakePeer(t, tn, {
    topicCode: '12345678',
    pakeCode: '12345679',
    server: true,
    onOpen: (p) => {
      p.send({ v: 2, t: 'wait' })
      p.send(evil)
    },
    onMessage: (p, m) => {
      if (m.t === 'hello') {
        p.send({ v: 2, t: 'wait' })
        p.send(evil)
      }
    }
  })

  const joining = pending(guard(b.accountLinkJoin({ code: '12345678' })))

  t.ok(await settle(() => p1.closed && p2.closed), 'joiner closed both impostor channels')
  t.is(p1.received.filter((m) => m.t === 'hello').length, 0, 'no hello to the unauthenticated peer')
  t.is(p2.received.filter((m) => m.t === 'hello').length, 0, 'no hello to the wrong-code peer')
  t.absent(p2.confirmed, 'wrong-code peer never confirmed')
  t.absent(joining.settled, 'join still pending')
  t.is(b.personId, before, 'fresh device kept its identity')

  await b.joinCancel()
  await settle(() => joining.settled)
  t.is(joining.error && joining.error.code, 'JOIN_CANCELLED')
  t.is(b.personId, before, 'identity unchanged after cancel')
})

test('secure pairing: an invite sent before wait is ignored', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const b = await makeSpaces(t, tn)
  await b.ensurePersonalSpace()
  const before = b.personId
  const attackerSeed = b4a.toString(crypto.randomBytes(32), 'hex')

  const joining = pending(guard(b.accountLinkJoin({ code: '12345678' })))
  // knows the code, so the exchange confirms, but sends the invite before `wait`
  const fake = await fakePeer(t, tn, {
    topicCode: '12345678',
    pakeCode: '12345678',
    server: true,
    onMessage: (p, m) => {
      if (m.t === 'hello') p.send({ v: 2, t: 'invite', invite: 'peernotes1:aaaa', account: { seed: attackerSeed } })
    }
  })

  t.ok(await settle(() => fake.received.some((m) => m.t === 'hello')), 'joiner sent hello after the exchange confirmed')
  t.ok(fake.confirmed, 'exchange confirmed with the right code')
  await new Promise((resolve) => setTimeout(resolve, 1000))
  t.absent(joining.settled, 'early invite ignored, join still pending')
  t.is(b.personId, before, 'identity unchanged')
  t.absent(fake.closed, 'channel stays open')

  await b.joinCancel()
  await settle(() => joining.settled)
  t.is(joining.error && joining.error.code, 'JOIN_CANCELLED')
})

test('secure pairing: two inviters in one bucket, joiner pairs with the right one', async function (t) {
  t.timeout(180000)
  const tn = await testnet(t)
  const a1 = await makeSpaces(t, tn)
  const a2 = await makeSpaces(t, tn)
  const b = await makeSpaces(t, tn)
  const s1 = await a1.createSharedSpace('One')
  const s2 = await a2.createSharedSpace('Two')

  const codes = ['12300001', '12300002']
  const orig = linkHelpers.newCode
  linkHelpers.newCode = () => codes.shift()
  let l1, l2
  try {
    l1 = await a1.linkCreate({ spaceId: s1.id, role: 'editor' })
    l2 = await a2.linkCreate({ spaceId: s2.id, role: 'editor' })
  } finally {
    linkHelpers.newCode = orig
  }
  t.ok(l1.linkId, 'first link created')
  t.alike(linkHelpers.codeTopic('12300001'), linkHelpers.codeTopic('12300002'), 'same bucket')

  const req1 = collectEvents(a1, 'link.request')
  const req2 = collectEvents(a2, 'link.request')
  const joining = guard(b.joinWithCode({ code: l2.code }))

  await waitFor(() => req2.length === 1, 60000)
  t.is(req1.length, 0, 'the other inviter raised no request')
  await a2.linkRespond({ linkId: l2.linkId, requestId: req2[0].requestId, allow: true })
  const joined = await joining
  t.is(joined.spaceId, s2.id, 'joined the inviter holding the code')
  t.absent(b.spaces.has(s1.id), 'did not join the other space')
  t.is(req1.length, 0, 'still no request on the other inviter')
})

test('secure pairing: more than linkMaxHellos wrong-code peers end the link', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const a = await makeSpaces(t, tn, { linkMaxHellos: 2 })
  const shared = await a.createSharedSpace('Attacked')
  const lnk = await a.linkCreate({ spaceId: shared.id, role: 'editor' })
  const code = lnk.code.replace(' ', '')
  const wrong = code.slice(0, 3) + String((Number(code[3]) + 1) % 10) + code.slice(4)

  const requests = collectEvents(a, 'link.request')
  const ended = collectEvents(a, 'link.ended')

  for (let i = 0; i < 3; i++) {
    const peer = await fakePeer(t, tn, { topicCode: code, pakeCode: wrong, server: false })
    t.ok(await settle(() => peer.closed || ended.length > 0), 'wrong-code peer ' + i + ' was cut off')
    t.absent(peer.confirmed, 'wrong-code peer never confirmed')
  }

  t.ok(await settle(() => ended.length > 0), 'link ended')
  t.is(ended[0].reason, 'too-many-attempts')
  t.is(requests.length, 0, 'no approval request was raised')
})

test('secure pairing: peers that take the confirm tag and leave without confirming still end the link', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const a = await makeSpaces(t, tn, { linkMaxHellos: 2 })
  const shared = await a.createSharedSpace('Offline guess')
  const lnk = await a.linkCreate({ spaceId: shared.id, role: 'editor' })
  const code = lnk.code.replace(' ', '')
  const wrong = code.slice(0, 3) + String((Number(code[3]) + 1) % 10) + code.slice(4)

  const requests = collectEvents(a, 'link.request')
  const ended = collectEvents(a, 'link.ended')

  for (let i = 0; i < 3; i++) {
    const peer = await fakePeer(t, tn, { topicCode: code, pakeCode: wrong, server: false, closeAfterTag: true })
    t.ok(
      await settle(() => (peer.tagReceived && peer.closed) || ended.length > 0),
      'peer ' + i + ' took the tag and left'
    )
    t.absent(peer.confirmed, 'wrong-code peer never confirmed')
  }

  t.ok(await settle(() => ended.length > 0), 'link ended')
  t.is(ended[0] && ended[0].reason, 'too-many-attempts')
  t.is(requests.length, 0, 'no approval request was raised')
})

test('secure pairing: pending confirms count against both attempt limits', function (t) {
  const core = Object.create(SpacesCore.prototype)
  core.linkMaxHellos = 2
  const link = {
    failedPakes: 0,
    peerFailures: new Map(),
    blockedPeers: new Set(),
    pendingPakes: new Set()
  }
  // Drive the inviter in memory with a stubbed exchange and no wire traffic.
  const placeholder = b4a.alloc(32)
  const encoded = pake.encodeShare(placeholder)
  let confirms = 0
  function exchange(peerKey) {
    const channel = {
      _peerKey: peerKey,
      _cp: { state: 'pake-sent', p: { finish: () => ({ tag: placeholder, verify: () => true }) } },
      userData: {
        send: ({ t: type }) => {
          if (type === 'confirm') confirms++
        }
      },
      close() {
        this.closed = true
      }
    }
    core._onLinkMessage(link, channel, { v: 2, t: 'pake', y: encoded })
    return channel
  }

  const first = exchange('first')
  const second = exchange('second')
  const excess = exchange('third')
  t.is(confirms, 2, 'unverified exchanges fill the link budget before any failures')
  t.ok(excess.closed, 'the over-budget channel closes')
  t.is(link.failedPakes, 0, 'denying a reservation does not charge a failure')

  core._onLinkMessage(link, first, { v: 2, t: 'confirm', tag: encoded })
  core._recordLinkFailure(link, second)
  t.is(link.failedPakes, 1, 'a failed reserved exchange is charged once')

  core.linkMaxHellos = 4
  link.failedPakes = 2
  link.peerFailures.set('same peer', 2)
  const last = exchange('same peer')
  const repeated = exchange('same peer')
  t.is(confirms, 3, 'the remaining per-peer slot allows only one outstanding confirm')
  t.ok(repeated.closed, 'the over-budget channel for the same peer closes')
  core._onLinkMessage(link, last, { v: 2, t: 'confirm', tag: encoded })
  t.is(last._cp.state, 'confirmed', 'the correct confirm succeeds after two prior failures')
  t.is(link.failedPakes, 2, 'verifying a confirm releases its slot without charging a failure')
  t.is(exchange('same peer')._cp.state, 'pake-recv', 'a released slot can be reserved again')
})

test('secure pairing: linkCreate avoids a bucket already used by a live link', async function (t) {
  t.timeout(60000)
  const tn = await testnet(t)
  const a = await makeSpaces(t, tn)
  const shared = await a.createSharedSpace('Buckets')
  const codes = ['12300001', '12399999', '45600000']
  const orig = linkHelpers.newCode
  let calls = 0
  linkHelpers.newCode = () => {
    calls++
    return codes.shift()
  }
  let l1, l2
  try {
    l1 = await a.linkCreate({ spaceId: shared.id, role: 'editor' })
    l2 = await a.linkCreate({ spaceId: shared.id, role: 'editor' })
  } finally {
    linkHelpers.newCode = orig
  }
  t.is(l1.code, '1230 0001')
  t.is(l2.code, '4560 0000', 'second link skipped the colliding bucket')
  t.is(calls, 3)
})

test('wrong-type codes fail clearly in both directions without approval prompts', async function (t) {
  t.timeout(60000)
  const tn = await testnet(t)
  const a = await makeSpaces(t, tn)
  const b = await makeSpaces(t, tn)
  await a.ensurePersonalSpace({ seed: false })
  await b.ensurePersonalSpace({ seed: false })
  const requests = collectEvents(a, 'link.request')
  const shared = await a.createSharedSpace('Wrong type')
  const spaceLink = await a.linkCreate({ spaceId: shared.id, role: 'editor' })
  let error
  try {
    await b.accountLinkJoin({ code: spaceLink.code })
  } catch (err) {
    error = err
  }
  t.is(error && error.code, 'WRONG_CODE_TYPE')
  const accountLink = await a.accountLinkCreate()
  error = null
  try {
    await b.joinWithCode({ code: accountLink.code })
  } catch (err) {
    error = err
  }
  t.is(error && error.code, 'WRONG_CODE_TYPE')
  t.is(requests.length, 0, 'neither mismatch prompts the owner')
  t.not(a.personId, b.personId, 'joiner never adopts the account')
})

function confirmedChannel(key = 'peer') {
  const sent = []
  return {
    _peerKey: key,
    _cp: { state: 'confirmed' },
    sent,
    userData: { send: (message) => sent.push(message) },
    close() {
      this.closed = true
    }
  }
}

test('link requests retain separate identities and carry full approval context', async function (t) {
  const tn = await testnet(t)
  const a = await makeSpaces(t, tn)
  const shared = await a.createSharedSpace('Design team')
  const created = await a.linkCreate({ spaceId: shared.id, role: 'viewer' })
  const live = a.links.get(created.linkId)
  const requests = collectEvents(a, 'link.request')
  const first = confirmedChannel('one')
  const second = confirmedChannel('two')
  a._onLinkMessage(live, first, { v: 2, t: 'hello', displayName: 'Alice', deviceLabel: 'Laptop' })
  a._onLinkMessage(live, second, { v: 2, t: 'hello', displayName: 'Bob', deviceLabel: 'Phone' })
  t.is(requests.length, 2)
  t.not(requests[0].requestId, requests[1].requestId)
  t.alike(
    requests.map((request) => [
      request.spaceName,
      request.role,
      request.account,
      request.displayName,
      request.deviceLabel
    ]),
    [
      ['Design team', 'viewer', false, 'Alice', 'Laptop'],
      ['Design team', 'viewer', false, 'Bob', 'Phone']
    ]
  )
  await a.linkRespond({ linkId: created.linkId, requestId: requests[0].requestId, allow: false })
  t.is(live.pending.get(requests[1].requestId).displayName, 'Bob', 'answering first leaves second unchanged')
  await a.linkRespond({ linkId: created.linkId, requestId: requests[1].requestId, allow: true })
  t.ok(second.sent.some((m) => m.t === 'invite'))
})

test('an invite send failure drops only that request and keeps the code usable', async function (t) {
  const core = Object.create(SpacesCore.prototype)
  core.log = () => {}
  const drops = collectEvents(core, 'link.request-ended')
  const first = confirmedChannel('first')
  const closing = confirmedChannel('closing')
  closing._conn = { destroying: true }
  const second = confirmedChannel('second')
  const send = second.userData.send
  second.userData.send = (message) => {
    send(message)
    return false
  }
  const live = {
    linkId: 'link',
    spaceId: 'space',
    inviteId: 'invite',
    pending: new Map([
      ['first', { channel: first }],
      ['closing', { channel: closing }],
      ['second', { channel: second }]
    ])
  }
  core.links = new Map([[live.linkId, live]])
  core.spaces = new Map([[live.spaceId, { myRole: async () => 'admin' }]])
  core.registry = { loadInvites: () => [{ inviteId: live.inviteId, expires: Infinity }] }
  core._membership = async () => ({ active: true })
  const respond = (requestId) => core.linkRespond({ linkId: live.linkId, requestId, allow: true })
  first.userData.send = () => {
    throw new Error('stream closed')
  }

  await t.exception(() => respond('first'), { code: 'REQUEST_DISCONNECTED' })
  await t.exception(() => respond('closing'), { code: 'REQUEST_DISCONNECTED' })
  t.alike(drops, [
    { linkId: 'link', requestId: 'first' },
    { linkId: 'link', requestId: 'closing' }
  ])
  t.alike(closing.sent, [], 'never sends to a stream that is closing')
  t.absent(live.pending.has('first'))
  t.absent(live.approved)
  t.ok(live.pending.has('second'))
  if (!live.approved) {
    await respond('second')
    t.ok(second.sent.some((m) => m.t === 'invite'))
    t.ok(live.approved)
  }
  clearTimeout(live.usedTimer)
})

test('closing a join channel clears its request without ending the link', function (t) {
  const core = Object.create(SpacesCore.prototype)
  const drops = collectEvents(core, 'link.request-ended')
  const live = {
    linkId: 'link',
    blockedPeers: new Set(),
    channels: new Set(),
    pendingPakes: new Set(),
    pending: new Map()
  }
  const channel = { open() {}, addMessage() {} }
  let close
  core._openLinkChannel(
    {
      stream: { remotePublicKey: b4a.alloc(32) },
      createChannel(options) {
        close = options.onclose
        return channel
      }
    },
    live
  )
  live.pending.set('request', { channel })
  close()
  t.is(live.pending.size, 0)
  t.alike(drops, [{ linkId: 'link', requestId: 'request' }])
  t.absent(live.approved)
})

test('three failures block one peer; thirty failures end the link', async function (t) {
  const tn = await testnet(t)
  const a = await makeSpaces(t, tn)
  const shared = await a.createSharedSpace('Budget')
  const created = await a.linkCreate({ spaceId: shared.id, role: 'editor' })
  const live = a.links.get(created.linkId)
  let disconnected = 0
  const fail = (key) => {
    const channel = confirmedChannel(key)
    channel._cp.state = 'pake-sent'
    channel._conn = {
      destroy: () => {
        disconnected++
      }
    }
    a._onLinkMessage(live, channel, { v: 2, t: 'bogus' })
  }
  for (let i = 0; i < 4; i++) fail('stranger')
  t.is(disconnected, 1, 'only offending peer disconnected at third failure')
  t.is(live.peerFailures.get('stranger'), 3, 'ignored after three failures')
  t.is(live.failedPakes, 3, 'ignored guesses do not burn global budget')
  t.absent(live.done, 'code remains usable')
  const good = confirmedChannel('real joiner')
  a._onLinkMessage(live, good, { v: 2, t: 'hello' })
  t.is(live.pending.size, 1, 'real joiner can still request approval')
  for (let i = 0; i < 26; i++) fail('other-' + i)
  t.absent(live.done, '29 total failures do not end link')
  fail('last')
  t.ok(live.done, '30th failure ends link')
})

test('invite revocation ends a live code and prevents late approval or later join', async function (t) {
  t.timeout(60000)
  const tn = await testnet(t)
  const a = await makeSpaces(t, tn)
  const b = await makeSpaces(t, tn, { codeFindTimeoutMs: 250 })
  const shared = await a.createSharedSpace('Revoked')
  const created = await a.linkCreate({ spaceId: shared.id, role: 'editor' })
  const live = a.links.get(created.linkId)
  const ended = collectEvents(a, 'link.ended')
  const requests = collectEvents(a, 'link.request')
  const channel = confirmedChannel()
  a._onLinkMessage(live, channel, { v: 2, t: 'hello' })
  await a.invitesRevoke({ spaceId: shared.id, inviteId: live.inviteId })
  t.is(ended[0].reason, 'revoked')
  await t.exception(
    () => a.linkRespond({ linkId: live.linkId, requestId: requests[0].requestId, allow: true }),
    /Link not found/
  )
  t.absent(
    channel.sent.some((m) => m.t === 'invite'),
    'revoked invite never sent'
  )
  let error
  try {
    await b.joinWithCode({ code: created.code })
  } catch (err) {
    error = err
  }
  t.is(error && error.code, 'CODE_NOT_FOUND')
})

test('approved link expiring during used delay ends as used and clears both timers', async function (t) {
  const tn = await testnet(t)
  const a = await makeSpaces(t, tn, { linkTtlMs: 1500 })
  const shared = await a.createSharedSpace('Timers')
  const created = await a.linkCreate({ spaceId: shared.id, role: 'editor' })
  const live = a.links.get(created.linkId)
  const requests = collectEvents(a, 'link.request')
  const ended = collectEvents(a, 'link.ended')
  a._onLinkMessage(live, confirmedChannel(), { v: 2, t: 'hello' })
  await a.linkRespond({ linkId: live.linkId, requestId: requests[0].requestId, allow: true })
  await waitFor(() => ended.length > 0)
  t.is(ended[0].reason, 'used', 'TTL sees approved state')
  t.is(live.timer, null)
  t.is(live.usedTimer, null, 'used timer cancelled by TTL')
  t.is(ended.length, 1)
})

test('concurrent approvals deliver only one invite', async function (t) {
  const tn = await testnet(t)
  const a = await makeSpaces(t, tn)
  const shared = await a.createSharedSpace('Approval race')
  const created = await a.linkCreate({ spaceId: shared.id, role: 'editor' })
  const live = a.links.get(created.linkId)
  const requests = collectEvents(a, 'link.request')
  const channels = [confirmedChannel('one'), confirmedChannel('two')]
  for (const channel of channels) a._onLinkMessage(live, channel, { v: 2, t: 'hello' })
  const results = await Promise.allSettled(
    requests.map((request) => a.linkRespond({ linkId: live.linkId, requestId: request.requestId, allow: true }))
  )
  t.is(results.filter((result) => result.status === 'fulfilled').length, 1)
  t.is(
    channels.flatMap((channel) => channel.sent).filter((message) => message.t === 'invite').length,
    1,
    'single use even across awaited role reads'
  )
})
