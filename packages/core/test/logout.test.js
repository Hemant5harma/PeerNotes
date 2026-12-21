const test = require('brittle')
const tmp = require('test-tmp')
const fs = require('fs')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const SpacesCore = require('../lib/core')
const AccountManager = require('../lib/account-manager')
const reader = require('../lib/reader')
const A = require('../lib/account')
const { testnet, waitFor } = require('./helpers')

// add-device-logout: log out of this device, and remote erase on Stop syncing.

function guard(promise) {
  promise.catch(() => {})
  return promise
}

async function makeCore(t, tn, opts = {}) {
  const storageDir = opts.storageDir || (await tmp(t))
  const core = new SpacesCore({ storageDir, bootstrap: tn.bootstrap, platform: 'windows', ...opts })
  await core.open()
  t.teardown(() => core.close().catch(() => {}))
  return core
}

function personalOf(core) {
  for (const s of core.spaces.values()) if (s._isPersonal) return s
  return null
}

function erasedEvent(core) {
  return new Promise((resolve) =>
    core.on('event', (n) => {
      if (n === 'account.erased') resolve()
    })
  )
}

async function linkPair(t, tn, aOpts = {}, bOpts = {}) {
  const a = await makeCore(t, tn, aOpts)
  const b = await makeCore(t, tn, bOpts)
  await a.ensurePersonalSpace()
  await b.ensurePersonalSpace()
  const requests = []
  a.on('event', (n, d) => {
    if (n === 'link.request') requests.push(d)
  })
  const lnk = await a.accountLinkCreate()
  const joining = guard(b.accountLinkJoin({ code: lnk.code, deviceName: 'Second device' }))
  await waitFor(() => requests.length > 0, 60000)
  await a.linkRespond({ linkId: lnk.linkId, requestId: requests[0].requestId, allow: true })
  await joining
  await waitFor(() => personalOf(b) && personalOf(b).writable, 120000)
  await waitFor(async () => (await a.account.status()).devices.length === 2, 60000)
  await waitFor(async () => (await b.account.status()).devices.length === 2, 60000)
  // both sides must know each other's network key (announced on join)
  await waitFor(async () => {
    const pa = personalOf(a)
    const pb = personalOf(b)
    const da = await reader.getDevice(pb.view, pa.myWriter)
    const db = await reader.getDevice(pa.view, pb.myWriter)
    return da && da.net && db && db.net
  }, 60000)
  return { a, b }
}

const entries = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : [])

test('logout: the last device needs the confirmation word and then erases everything', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const storageDir = await tmp(t)
  const a = await makeCore(t, tn, { storageDir })
  await a.ensurePersonalSpace()
  const before = a.personId

  const ask = await a.account.logout({})
  t.is(ask.erased, false, 'nothing erased without confirmation')
  t.is(ask.lastDevice, true, 'reports the last device')
  t.is(typeof ask.phraseSaved, 'boolean', 'reports whether the phrase was saved')
  t.ok(personalOf(a), 'still has its Personal space')

  const wrong = await a.account.logout({ confirm: 'yes' })
  t.is(wrong.erased, false, 'any other word does not erase')

  const erased = erasedEvent(a)
  const res = await a.account.logout({ confirm: 'erase' })
  t.is(res.erased, true, 'erased with the confirmation word')
  await erased
  t.alike(entries(storageDir), [], 'the storage directory is empty')

  const fresh = await makeCore(t, tn, { storageDir })
  t.not(fresh.personId, before, 'a new engine on the same directory has a new identity')
  t.is(fresh.spaces.size, 0, 'and no spaces')
})

test('logout: with another device online, that device stops listing this one and its writers are removed', async function (t) {
  t.timeout(360000)
  const tn = await testnet(t)
  const storageDir = await tmp(t)
  const { a, b } = await linkPair(t, tn, { storageDir })
  const pa = personalOf(a)
  const pb = personalOf(b)
  const aWriter = pa.myWriter

  // A shared space created on A, which B (same account) also receives.
  const spaceId = (await a.createSharedSpace('Team')).id
  await waitFor(() => b.spaces.has(spaceId) && b.spaces.get(spaceId).writable, 120000)
  const aSharedWriter = a.spaces.get(spaceId).myWriter

  const erased = erasedEvent(a)
  const res = await a.account.logout({})
  t.is(res.erased, true, 'logged out and erased')
  t.is(res.removalDelivered, true, 'the removal reached B first')
  await erased
  t.alike(entries(storageDir), [], 'A has no local data left')

  await waitFor(async () => {
    const d = await reader.getDevice(pb.view, aWriter)
    return d && d.status === 'removed'
  }, 60000)
  t.ok(
    (await b.account.status()).devices.every((d) => d.deviceId !== aWriter),
    'B no longer lists A'
  )
  await waitFor(async () => {
    const d = await reader.getDevice(b.spaces.get(spaceId).view, aSharedWriter)
    return d && d.status === 'removed'
  }, 60000)
  t.pass("A's writer is removed in the shared space too")
})

test('logout: nothing is erased when no other device receives the removal, unless forced', async function (t) {
  t.timeout(360000)
  const tn = await testnet(t)
  const storageDir = await tmp(t)
  const { a, b } = await linkPair(t, tn, { storageDir, logoutDeliveryMs: 1500 })
  const spaceId = (await a.createSharedSpace('Team')).id
  await waitFor(() => b.spaces.get(spaceId)?.writable, 120000)
  await b.close()
  await waitFor(() => a.conns.size === 0, 30000)
  // Isolate logout from directory reconciliation and count events, excluding Autobase acknowledgements.
  a.account.stop()
  await waitFor(() => !a.account._reconciling)
  const spaces = [...a.spaces.values()]
  const eventCounts = () => Promise.all(spaces.map(async (space) => (await reader.getDigest(space.view)).count))
  const before = await eventCounts()

  const res = await a.account.logout({})
  t.is(res.erased, false, 'not erased')
  t.is(res.removalDelivered, false, 'reports that the removal was not delivered')
  t.ok(entries(storageDir).length > 0, 'local data is still there')
  t.alike(await eventCounts(), before, 'no writes in Personal or the shared space')
  for (const space of spaces) {
    t.is((await reader.getDevice(space.view, space.myWriter)).status, 'active')
    t.ok(space.writable, 'the space is still editable')
  }

  const forced = await a.account.logout({ force: true })
  t.is(forced.erased, true, 'force erases')
  t.is(forced.removalDelivered, false, 'force still reports that the removal was not delivered')
  t.alike(entries(storageDir), [], 'local data is gone')
})

test('logout: a removal without delivery stays visible and the device can still erase', async function (t) {
  t.timeout(360000)
  const tn = await testnet(t)
  const { a, b } = await linkPair(t, tn, { logoutDeliveryMs: 200 })
  const spaceId = (await a.createSharedSpace('Team')).id
  await waitFor(() => b.spaces.get(spaceId)?.writable, 120000)
  const shared = a.spaces.get(spaceId)
  const writer = shared.myWriter
  await b.spaces.get(spaceId).write('device.remove', { target: writer })
  await waitFor(async () => (await reader.getDevice(shared.view, writer))?.status === 'removed', 60000)
  t.is((await a.listSpaces()).find((space) => space.spaceId === spaceId).access, 'removed')
  const p = personalOf(a)
  const write = p.write.bind(p)
  p.write = async (...args) => {
    const result = await write(...args)
    if (args[0] === 'device.remove') await b.close()
    return result
  }
  a._deliveredTo = () => false

  const result = await a.account.logout({})
  t.alike(result, { erased: false, removalDelivered: false, deviceRemoved: true })
  t.is((await a.listSpaces()).find((space) => space.spaceId === p.id).access, 'removed')
  t.alike(await a.account.logout({}), result, 'a subsequent attempt still offers recovery')
  const forced = await a.account.logout({ force: true })
  t.is(forced.erased, true)
})

test('logout does not suggest relinking after the person was removed from a space', async function (t) {
  const account = Object.create(AccountManager.prototype)
  const person = 'member'
  const personal = {
    myWriter: 'current',
    view: {
      get: async () => ({ value: { person, status: 'active' } }),
      async *createReadStream() {
        yield { value: { writer: 'other', person, status: 'active' } }
      }
    }
  }
  const shared = {
    _myDevice: async () => ({ person, status: 'removed' }),
    view: { get: async () => ({ value: { personId: person, status: 'removed' } }) }
  }
  account.resolvePersonal = async () => personal
  account.channels = new Set()
  account.core = {
    personId: person,
    logoutDeliveryMs: 0,
    conns: new Set(),
    spaces: new Map([
      ['personal', personal],
      ['shared', shared]
    ])
  }
  t.alike(await account.logout(), { erased: false, removalDelivered: false })
})

test('remote erase: stop syncing with erase makes the removed device erase itself', async function (t) {
  t.timeout(360000)
  const tn = await testnet(t)
  const bDir = await tmp(t)
  const { a, b } = await linkPair(t, tn, {}, { storageDir: bDir })
  const pb = personalOf(b)

  const erased = erasedEvent(b)
  const res = await a.account.stopSyncing({ deviceId: pb.myWriter, erase: true })
  t.is(res.removed, true)
  t.is(res.eraseRequested, true)
  t.ok(
    await reader.getSetting(personalOf(a).view, 'device.erase.' + pb.myWriter),
    'the request is recorded in the Personal space'
  )
  await erased
  t.pass('B erased itself after receiving the notice')
  await waitFor(() => entries(bDir).length === 0, 30000)
  t.pass('B has no local data left')
})

test('remote erase: the erase-only connection never replicates to the removed device', async function (t) {
  t.timeout(360000)
  const tn = await testnet(t)
  const { a, b } = await linkPair(t, tn)
  const pb = personalOf(b)
  const bNet = b4a.toString(b.swarm.keyPair.publicKey, 'hex')
  const bWriter = pb.myWriter // read before B erases and closes its spaces
  // Record every connection A starts replicating on, from the removal onwards.
  const replicatedTo = []
  const replicate = a.store.replicate.bind(a.store)
  a.store.replicate = (conn, ...rest) => {
    replicatedTo.push(conn.remotePublicKey ? b4a.toString(conn.remotePublicKey, 'hex') : null)
    return replicate(conn, ...rest)
  }
  const sentNotice = []
  const send = a.account.sendEraseNotice.bind(a.account)
  a.account.sendEraseNotice = (conn, target) => {
    sentNotice.push(target)
    return send(conn, target)
  }

  const erased = erasedEvent(b)
  await a.account.stopSyncing({ deviceId: bWriter, erase: true })
  await erased
  t.ok(sentNotice.includes(bWriter), 'B was reached through the erase notice')
  t.absent(replicatedTo.includes(bNet), 'A never replicated to B after the removal')
})

test('remote erase: without the option the removed device keeps its data', async function (t) {
  t.timeout(360000)
  const tn = await testnet(t)
  const bDir = await tmp(t)
  const { a, b } = await linkPair(t, tn, {}, { storageDir: bDir })
  const pb = personalOf(b)
  let erased = false
  b.on('event', (n) => {
    if (n === 'account.erased') erased = true
  })
  const res = await a.account.stopSyncing({ deviceId: pb.myWriter })
  t.is(res.eraseRequested, false)
  t.absent(await reader.getSetting(personalOf(a).view, 'device.erase.' + pb.myWriter), 'no erase request recorded')
  await new Promise((resolve) => setTimeout(resolve, 8000))
  t.is(erased, false, 'B was not erased')
  t.ok(personalOf(b), 'B still has its Personal space')
})

test('remote erase: a notice that is forged, for another device or from another connection is ignored', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const a = await makeCore(t, tn)
  await a.ensurePersonalSpace()
  const p = personalOf(a)
  let erased = false
  a.on('event', (n) => {
    if (n === 'account.erased') erased = true
  })
  const handshakeHash = crypto.randomBytes(32)
  const conn = { handshakeHash }
  const target = b4a.from(p.myWriter, 'hex')
  const send = (m) => a.account._onEraseNotice(conn, { v: 1, ...m })

  const stranger = crypto.keyPair()
  await send({ target: p.myWriter, sig: b4a.toString(A.signEraseNotice(stranger, handshakeHash, target), 'hex') })
  t.is(erased, false, 'signed by another identity: ignored')

  const other = crypto.randomBytes(32)
  await send({
    target: b4a.toString(other, 'hex'),
    sig: b4a.toString(A.signEraseNotice(a.identity, handshakeHash, other), 'hex')
  })
  t.is(erased, false, 'for another device: ignored')

  await send({
    target: p.myWriter,
    sig: b4a.toString(A.signEraseNotice(a.identity, crypto.randomBytes(32), target), 'hex')
  })
  t.is(erased, false, 'bound to another connection: ignored')

  await send({ target: p.myWriter, sig: 'zz' })
  t.is(erased, false, 'malformed: ignored')
  t.ok(personalOf(a), 'still has its data')
})
