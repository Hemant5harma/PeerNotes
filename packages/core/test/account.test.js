const test = require('brittle')
const tmp = require('test-tmp')
const fs = require('fs')
const path = require('path')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const SpacesCore = require('../lib/core')
const createDispatcher = require('../lib/dispatcher')
const reader = require('../lib/reader')
const A = require('../lib/account')
const { testnet, waitFor } = require('./helpers')

// Accounts: one account key shared by all devices, 24-word phrase.

function guard(promise) {
  promise.catch(() => {})
  return promise
}

async function makeCore(t, tn, opts = {}) {
  const storageDir = opts.storageDir || (await tmp(t))
  const core = new SpacesCore({ storageDir, bootstrap: tn.bootstrap, platform: 'windows', ...opts })
  await core.open()
  t.teardown(() => core.close())
  return core
}

function collect(core) {
  const out = []
  core.on('event', (n, data) => out.push({ n, data }))
  return out
}

function personalOf(core) {
  for (const s of core.spaces.values()) if (s._isPersonal) return s
  return null
}

async function noteBody(core, spaceId, noteId) {
  const notes = await core.notesList({ spaceId })
  if (!notes.some((n) => n.noteId === noteId)) return null
  return (await core.noteGet({ spaceId, noteId })).body
}

// A (existing) links B (fresh) with the 8-digit code.
// joinOpts overrides the accountLinkJoin params (e.g. { deviceName: undefined }
// to link with the joiner's default device label).
async function linkPair(t, tn, aOpts = {}, bOpts = {}, joinOpts = {}) {
  const a = await makeCore(t, tn, aOpts)
  const b = await makeCore(t, tn, bOpts)
  const evA = collect(a)
  const evB = collect(b)
  await a.ensurePersonalSpace()
  await b.ensurePersonalSpace()
  const requests = []
  a.on('event', (n, d) => {
    if (n === 'link.request') requests.push(d)
  })
  const lnk = await a.accountLinkCreate()
  t.alike(Object.keys(lnk).sort(), ['code', 'expires', 'linkId', 'role'], 'account link returns only code metadata')
  t.ok(/^\d{4} \d{4}$/.test(lnk.code), 'formatted account code')
  t.ok(lnk.expires > Date.now(), 'account code expires in the future')
  t.absent('qr' in lnk, 'no account QR bearer token')
  t.absent('invite' in lnk, 'no account invite bearer token')
  const joining = guard(b.accountLinkJoin({ code: lnk.code, deviceName: 'Second device', ...joinOpts }))
  await waitFor(() => requests.length > 0, 60000)
  await a.linkRespond({ linkId: lnk.linkId, requestId: requests[0].requestId, allow: true })
  const joined = await joining
  return { a, b, lnk, joined, request: requests[0], evA, evB }
}

test('account pair proof: binds the account identity, invite id and writer key', function (t) {
  const identity = crypto.keyPair()
  const inviteId = crypto.randomBytes(32)
  const writerKey = crypto.keyPair().publicKey
  const sig = A.signPairProof(identity, inviteId, writerKey)
  t.is(sig.byteLength, 64, 'Ed25519 signature')
  t.ok(A.verifyPairProof(identity.publicKey, sig, inviteId, writerKey), 'round trip')
  t.absent(A.verifyPairProof(identity.publicKey, sig, inviteId, crypto.keyPair().publicKey), 'wrong writer')
  t.absent(A.verifyPairProof(identity.publicKey, sig, crypto.randomBytes(32), writerKey), 'wrong invite')
  t.absent(A.verifyPairProof(crypto.keyPair().publicKey, sig, inviteId, writerKey), 'wrong identity')
  t.absent(A.verifyPairProof(identity.publicKey, b4a.alloc(64), inviteId, writerKey), 'invalid signature')
  t.absent(A.verifyPairProof(identity.publicKey, sig.subarray(1), inviteId, writerKey), 'malformed signature')
  t.absent(A.verifyPairProof(identity.publicKey, sig, b4a.alloc(31), writerKey), 'malformed binding')
  const message = b4a.concat([b4a.from('peernotes/account-pair/v1'), inviteId, writerKey])
  t.ok(crypto.verify(message, sig, identity.publicKey), 'specified domain and byte layout')
})

test('phrase: seed <-> 24 words round trip, wrong word index, checksum', function (t) {
  const kp = crypto.keyPair()
  const seed = A.seedOf(kp)
  const words = A.seedToWords(seed)
  t.is(words.length, 24, '24 words')
  t.ok(b4a.equals(A.wordsToSeed(words), seed), 'round trip')
  t.ok(b4a.equals(A.wordsToSeed(words.map((w) => ' ' + w.toUpperCase() + ' ')), seed), 'case/space tolerant')
  t.ok(b4a.equals(A.identityFromSeed(A.wordsToSeed(words)).publicKey, kp.publicKey), 'phrase -> same public key')

  const bad = words.slice()
  bad[6] = 'notaword'
  try {
    A.wordsToSeed(bad)
    t.fail('should throw')
  } catch (e) {
    t.is(e.code, 'INVALID_PHRASE')
    t.is(e.details.wordIndex, 6, 'unknown word names its index')
    t.ok(e.message.includes('Word 7'), 'message uses the 1-based number')
  }

  try {
    A.wordsToSeed(words.slice(0, 12))
    t.fail('should throw')
  } catch (e) {
    t.is(e.code, 'INVALID_PHRASE')
    t.is(e.details.reason, 'length')
  }

  // a one-letter typo that lands on another valid word breaks the checksum and is located
  const { wordlist } = require('@scure/bip39/wordlists/english')
  let located = false
  outer: for (let i = 0; i < words.length && !located; i++) {
    for (const cand of wordlist) {
      if (cand === words[i] || cand.length !== words[i].length) continue
      let diff = 0
      for (let k = 0; k < cand.length; k++) if (cand[k] !== words[i][k]) diff++
      if (diff !== 1) continue
      const w2 = words.slice()
      w2[i] = cand
      try {
        A.wordsToSeed(w2)
      } catch (e) {
        if (e.details.reason === 'checksum') {
          t.ok(e.details.suspects.includes(i), 'checksum error suspects include the wrong word')
          if (e.details.wordIndex !== null) t.is(e.details.wordIndex, i, 'unique suspect is named')
          located = true
          continue outer
        }
      }
    }
  }
  t.ok(located, 'found a checksum case to test')
})

test('account: existing identity gives a phrase; phrase restores the same key', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const d = createDispatcher(() => core)
  const before = core.personId
  const status0 = await d.handle('account.status', {})
  t.is(status0.ok, true)
  t.is(status0.result.phraseShown, false)
  t.is(status0.result.phraseSaved, false)
  t.is((await d.handle('account.phrase.get', {})).ok, false, 'no unconfirmed phrase alias')
  const res = await d.handle('account.showPhrase', { confirm: true })
  t.is(res.result.words.length, 24)
  t.ok(
    b4a.equals(A.identityFromSeed(A.wordsToSeed(res.result.words)).publicKey, b4a.from(before, 'hex')),
    'same public key'
  )
  t.is((await d.handle('account.status', {})).result.phraseShown, true)
  const noConfirm = await d.handle('account.showPhrase', { confirm: false })
  t.is(noConfirm.ok, false, 'showPhrase needs confirm')
  t.is((await d.handle('account.showPhrase', {})).ok, false, 'confirm is required')
  const created = await d.handle('account.createPhrase', { confirm: true })
  t.alike(created.result.words, res.result.words, 'create/show give the identity phrase')
  t.alike((await d.handle('account.showPhrase', { confirm: true })).result.words, res.result.words)
  const wrong = res.result.words.slice()
  wrong[0] = wrong[0] === 'abandon' ? 'ability' : 'abandon'
  const v0 = await d.handle('account.verifyPhrase', { words: wrong })
  t.is(v0.ok === true && v0.result.ok === true, false, 'wrong phrase does not verify')
  t.is((await d.handle('account.status', {})).result.phraseSaved, false)
  const v1 = await d.handle('account.verifyPhrase', { words: res.result.words })
  t.is(v1.result.ok, true)
  t.is((await d.handle('account.status', {})).result.phraseSaved, true)
  t.ok(Array.isArray((await d.handle('account.devices', {})).result.devices))
  const raw = fs.readFileSync(path.join(core.storageDir, 'account.json'), 'utf8')
  t.absent(raw.includes(res.result.words[0] + ' ' + res.result.words[1]), 'phrase not in account.json')

  const bad = await d.handle('account.restore', { words: res.result.words.map((w, i) => (i === 3 ? 'zzzz' : w)) })
  t.is(bad.ok, false)
  t.is(bad.error.code, 'INVALID_PHRASE')
  t.is(bad.error.details.wordIndex, 3)
  const bad2 = await d.handle('account.restore', { words: ['one'] })
  t.is(bad2.error.code, 'INVALID_INPUT')
})

test('account: link shares one person, distinct devices, notes sync both ways, no secrets in events/logs', async function (t) {
  t.timeout(180000)
  const tn = await testnet(t)
  const logs = []
  const origLog = console.log
  console.log = (...args) => {
    logs.push(args.join(' '))
  }
  t.teardown(() => {
    console.log = origLog
  })

  const { a, b, request, evA, evB } = await linkPair(t, tn)
  t.is(request.account, true, 'request is flagged as an account link')
  t.is(request.deviceLabel, 'Second device')

  t.is(b.personId, a.personId, 'same person id on both devices')
  await waitFor(() => personalOf(b) && personalOf(b).writable, 60000)
  t.is(b.spaces.size, 1, 'old empty personal space dropped on the new device')
  const pa = personalOf(a)
  const pb = personalOf(b)
  t.is(pa.id, pb.id, 'same Personal space')
  t.not(pa.myWriter, pb.myWriter, 'device ids differ')

  await waitFor(async () => (await a.account.status()).devices.length === 2, 60000)
  const { persons, devices } = await a.membersList({ spaceId: pa.id })
  t.is(persons.filter((p) => p.status === 'active').length, 1, 'one person in the member list')
  t.is(devices.filter((d) => d.status === 'active').length, 2, 'two devices')

  // notes both ways
  const { folderId } = (await a.foldersList({ spaceId: pa.id })).length
    ? { folderId: (await a.foldersList({ spaceId: pa.id }))[0].folderId }
    : await a.folderCreate({ spaceId: pa.id, name: 'Work' })
  const n1 = await a.noteCreateText({ spaceId: pa.id, folderId, name: 'From A', text: 'hello from A' })
  await waitFor(async () => (await noteBody(b, pb.id, n1.noteId)) === 'hello from A', 60000)
  const n2 = await b.noteCreateText({ spaceId: pb.id, folderId, name: 'From B', text: 'hello from B' })
  await waitFor(async () => (await noteBody(a, pa.id, n2.noteId)) === 'hello from B', 60000)
  t.pass('notes sync both ways')

  // presence + names through account.status
  await waitFor(async () => {
    const st = await a.account.status()
    const other = st.devices.find((d) => !d.thisDevice)
    return other && other.online
  }, 60000)
  const st = await a.account.status()
  t.is(st.devices.find((d) => !d.thisDevice).name, 'Second device', 'device name travels')
  t.is(st.devices.find((d) => d.thisDevice).platform, 'windows')
  t.is(st.account.state, 'ready')

  // the seed / phrase never appears in events or logs
  const seedHex = b4a.toString(A.seedOf(a.identity), 'hex')
  const words = (await a.account.phraseGet()).words
  const blob =
    JSON.stringify(evA) +
    JSON.stringify(evB) +
    logs.join('\n') +
    a.logger.lines().join('\n') +
    b.logger.lines().join('\n')
  t.absent(blob.includes(seedHex), 'seed hex not in events/logs')
  t.absent(blob.includes(b4a.toString(a.identity.secretKey, 'hex')), 'secret key not in events/logs')
  t.absent(blob.includes(words.slice(0, 3).join(' ')), 'phrase not in events/logs')
  t.absent(
    evA.concat(evB).some((e) => e.n === 'account.changed' && JSON.stringify(e.data).includes(seedHex)),
    'account.changed carries no secret'
  )
})

test('account: link onto a non-fresh device fails with NOT_FRESH; shared spaces follow the account', async function (t) {
  t.timeout(180000)
  const tn = await testnet(t)
  const a = await makeCore(t, tn)
  const b = await makeCore(t, tn)
  await a.ensurePersonalSpace()
  const pb0 = await b.ensurePersonalSpace()
  const f = await b.folderCreate({ spaceId: pb0.id, name: 'Mine' })
  await b.noteCreateText({ spaceId: pb0.id, folderId: f.folderId, name: 'Precious', text: 'x' })

  const lnk = await a.accountLinkCreate()
  let err
  try {
    await b.accountLinkJoin({ code: lnk.code })
  } catch (e) {
    err = e
  }
  t.is(err && err.code, 'NOT_FRESH', 'link onto a device with notes is refused')

  let err2
  try {
    await b.account.restore({ words: A.seedToWords(A.seedOf(a.identity)) })
  } catch (e) {
    err2 = e
  }
  t.is(err2 && err2.code, 'NOT_FRESH', 'restore onto a device with notes is refused')
  t.is(b.personId === a.personId, false, 'identity untouched')
})

test("account: linked device gets the account's shared spaces", async function (t) {
  t.timeout(240000)
  const tn = await testnet(t)
  const { a, b } = await linkPair(t, tn)
  await waitFor(async () => (await a.account.status()).devices.length === 2, 60000)
  const shared = await a.createSharedSpace('Team')
  await waitFor(() => b.spaces.has(shared.id) && b.spaces.get(shared.id).writable, 120000)
  t.pass('shared space opened and writable on the linked device')
  const { folderId } = await a.folderCreate({ spaceId: shared.id, name: 'F' })
  const n = await a.noteCreateText({ spaceId: shared.id, folderId, name: 'S', text: 'shared text' })
  await waitFor(async () => (await noteBody(b, shared.id, n.noteId)) === 'shared text', 60000)
  const { persons } = await b.membersList({ spaceId: shared.id })
  t.is(persons.filter((p) => p.status === 'active').length, 1, 'still one person in the shared space')
})

test('account: shared space access explains waiting, approval and the viewer role', async function (t) {
  t.timeout(360000)
  const tn = await testnet(t)
  const storageDir = await tmp(t)
  const { a, b } = await linkPair(t, tn, { storageDir })
  const viewer = await makeCore(t, tn)
  const access = async (core, id) => (await core.listSpaces()).find((space) => space.spaceId === id)?.access
  // Hold approval until the only device that can grant it has restarted.
  a.account._fulfilRequests = async () => {}
  const { id: spaceId } = await a.createSharedSpace('Team')
  const invite = await a.createInvite({ spaceId, role: 'viewer' })
  await viewer.joinSpace({ invite: invite.invite })
  await waitFor(async () => {
    const space = b.spaces.get(spaceId)
    return space && (await reader.getMeta(space.view))
  }, 120000)
  t.is(await access(a, spaceId), 'edit', 'the owner can edit')
  t.is(await access(viewer, spaceId), 'viewer', 'the viewer sees their role')
  t.absent(await b.spaces.get(spaceId)._myDevice(), 'the linked device has no space writer record yet')
  await a.close()
  t.is(await access(b, spaceId), 'waiting', 'the linked device is waiting for approval')

  const reopened = await makeCore(t, tn, { storageDir })
  await waitFor(() => b.spaces.get(spaceId)?.writable, 120000)
  t.is(await access(b, spaceId), 'edit', 'approval becomes visible when the owner device returns')

  await reopened.memberUpdate({ spaceId, person: viewer.personId, role: 'editor' })
  await waitFor(async () => (await viewer.spaces.get(spaceId).myRole()) === 'editor', 60000)
  t.is(await access(viewer, spaceId), 'edit', 'a role change restores editing')
  await viewer.memberUpdate({ spaceId, person: viewer.personId, displayName: 'New name' })
  t.is(await access(viewer, spaceId), 'edit', 'a display name change preserves editing')
})

test('account: restore from phrase on a fresh device while another device is online', async function (t) {
  t.timeout(240000)
  const tn = await testnet(t)
  const a = await makeCore(t, tn)
  const pa = await a.ensurePersonalSpace()
  const folders = await a.foldersList({ spaceId: pa.id })
  const n = await a.noteCreateText({
    spaceId: pa.id,
    folderId: folders[0].folderId,
    name: 'Old note',
    text: 'restored text'
  })
  const words = (await a.account.phraseGet()).words

  const c = await makeCore(t, tn)
  await c.ensurePersonalSpace()
  const events = collect(c)
  const res = await c.account.restore({ words, deviceName: 'Third PC' })
  t.is(res.state, 'waiting-for-devices')
  t.is(c.personId, a.personId, 'same identity after restore')

  await waitFor(async () => {
    const p = personalOf(c)
    return p && p.writable && (await noteBody(c, p.id, n.noteId)) === 'restored text'
  }, 120000)
  t.pass('restored device got the Personal space notes')
  await waitFor(async () => (await c.account.status()).account.state === 'ready', 60000)
  const st = await c.account.status()
  t.is(st.devices.length, 2)
  t.ok(
    st.devices.some((d) => !d.thisDevice && d.online),
    'restored device counts its already verified grantor online'
  )
  t.is(st.phraseSaved, true)
  t.ok(
    events.some((e) => e.n === 'account.changed'),
    'account.changed emitted'
  )
  t.is(c.spaces.size, 1)
  await waitFor(
    async () => (await a.account.status()).devices.some((d) => d.deviceId === personalOf(c).myWriter && d.online),
    30000
  )
  t.pass('grantor counts the restored device online without reconnecting')
})

test('account: restore with no device online waits, then succeeds when one comes online', async function (t) {
  t.timeout(240000)
  const tn = await testnet(t)
  const aDir = await tmp(t)
  let a = new SpacesCore({ storageDir: aDir, bootstrap: tn.bootstrap, platform: 'windows' })
  await a.open()
  const pa = await a.ensurePersonalSpace()
  const folders = await a.foldersList({ spaceId: pa.id })
  const n = await a.noteCreateText({
    spaceId: pa.id,
    folderId: folders[0].folderId,
    name: 'Waiting note',
    text: 'later'
  })
  const words = (await a.account.phraseGet()).words
  await a.close()

  const c = await makeCore(t, tn)
  await c.ensurePersonalSpace()
  const d = createDispatcher(() => c)
  const res = await d.handle('account.restore', { words, deviceName: 'Late PC' })
  t.is(res.ok, true)
  t.is(res.result.state, 'waiting-for-devices')
  t.is(await c.ensurePersonalSpace(), null, 'app startup does not create a new Personal space while waiting')
  await new Promise((resolve) => setTimeout(resolve, 3000))
  t.is((await c.account.status()).account.state, 'waiting-for-devices', 'still waiting')
  t.is(c.spaces.size, 0)

  a = new SpacesCore({ storageDir: aDir, bootstrap: tn.bootstrap, platform: 'windows' })
  await a.open()
  t.teardown(() => a.close())

  await waitFor(async () => {
    const p = personalOf(c)
    return p && p.writable && (await noteBody(c, p.id, n.noteId)) === 'later'
  }, 180000)
  await waitFor(async () => (await c.account.status()).account.state === 'ready', 60000)
  t.pass('restore completed after the other device came online')
})

test('account: stop syncing with a device cuts it off', async function (t) {
  t.timeout(240000)
  const tn = await testnet(t)
  const { a, b } = await linkPair(t, tn)
  const pa = personalOf(a)
  const pb = personalOf(b)
  await waitFor(async () => (await a.account.status()).devices.length === 2, 60000)
  const folders = await a.foldersList({ spaceId: pa.id })
  const folderId = folders[0].folderId

  const before = await a.noteCreateText({ spaceId: pa.id, folderId, name: 'Before', text: 'before' })
  await waitFor(async () => (await noteBody(b, pb.id, before.noteId)) === 'before', 60000)

  // the removing device must know the other device's network key (announced on join)
  await waitFor(async () => {
    const dev = await reader.getDevice(pa.view, pb.myWriter)
    return dev && dev.net
  }, 60000)

  const dev = (await a.account.status()).devices.find((x) => !x.thisDevice)
  let selfErr
  try {
    await a.account.deviceRemove({ deviceId: pa.myWriter })
  } catch (e) {
    selfErr = e
  }
  t.is(selfErr && selfErr.code, 'INVALID_INPUT', 'cannot remove this device from itself')

  const res = await a.account.stopSyncing({ deviceId: dev.deviceId })
  t.is(res.removed, true)
  t.is(res.stillHoldsKey, true, 'result says the removed device still holds the key')
  t.is(res.keyRotated, false)
  t.is((await a.account.status()).devices.length, 1, 'removed from the device list')

  await waitFor(
    () =>
      b.conns.size === 0 ||
      ![...b.conns].some((c) => a.swarm && b4a.equals(c.remotePublicKey, a.swarm.keyPair.publicKey)),
    30000
  )
  const after = await a.noteCreateText({ spaceId: pa.id, folderId, name: 'After', text: 'after removal' })
  await new Promise((resolve) => setTimeout(resolve, 8000))
  t.is(await noteBody(b, pb.id, after.noteId), null, 'removed device does not receive new edits')
  t.is(await noteBody(a, pa.id, after.noteId), 'after removal', 'remaining device has them')
})

test('account: rename a device', async function (t) {
  t.timeout(180000)
  const tn = await testnet(t)
  const { a, b } = await linkPair(t, tn)
  await waitFor(async () => (await a.account.status()).devices.length === 2, 60000)
  const dev = (await a.account.status()).devices.find((x) => !x.thisDevice)
  await a.account.deviceRename({ deviceId: dev.deviceId, name: 'Phone' })
  const st = await a.account.status()
  t.is(st.devices.find((x) => x.deviceId === dev.deviceId).name, 'Phone')
  await waitFor(async () => (await b.account.status()).devices.some((d) => d.thisDevice && d.name === 'Phone'), 30000)
  for (let i = 0; i < 3; i++) await b.account.ensureAnnounced()
  t.is(b.account.data.deviceName, 'Phone', 'the synced label replaces the stale local cache')
  t.is((await reader.getDevice(personalOf(a).view, dev.deviceId)).label, 'Phone', 'the remote rename sticks')
  await b.account.profileSet({ deviceName: 'My phone' })
  await waitFor(async () => (await reader.getDevice(personalOf(a).view, dev.deviceId)).label === 'My phone', 30000)
  t.absent(b.account.data.deviceNameLocal, 'local name intent is cleared after writing')
})

test('account: synced display names settle despite different local caches', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const { a, b } = await linkPair(t, tn)
  const shared = await a.createSharedSpace('Names')
  await waitFor(() => b.spaces.has(shared.id) && b.spaces.get(shared.id).writable, 60000)
  a.account.data.displayName = 'Earlier A'
  b.account.data.displayName = 'Earlier B'
  await a.account.profileSet({ displayName: 'Alice' })
  await waitFor(async () => {
    await a.account.reconcile()
    await b.account.reconcile()
    return (
      b.account.data.displayName === 'Alice' &&
      (await reader.getPerson(shared.view, a.personId)).displayName === 'Alice' &&
      (await reader.getPerson(b.spaces.get(shared.id).view, b.personId)).displayName === 'Alice'
    )
  }, 60000)
  t.is((await b.account.status()).displayName, 'Alice')
  let writes = 0
  for (const core of [a, b]) {
    for (const space of core.spaces.values()) {
      const write = space.write.bind(space)
      space.write = (type, payload) => {
        if (type === 'member.update') writes++
        return write(type, payload)
      }
    }
  }
  for (let i = 0; i < 3; i++) {
    await a.account.reconcile()
    await b.account.reconcile()
  }
  t.is(writes, 0, 'settled devices make no further name writes')
  await b.account.profileSet({ displayName: '' })
  await waitFor(async () => {
    await a.account.reconcile()
    return a.account.data.displayName === '' && (await reader.getPerson(shared.view, a.personId)).displayName === ''
  }, 30000)
  t.is((await a.account.status()).displayName, '', 'clearing a name also syncs')
})

test('account: a writable timeout rolls back a paired link and retry succeeds', async function (t) {
  await failedLinkRetry(t, false)
})

test('account: cancelling while a paired space opens cleans up before retry', async function (t) {
  await failedLinkRetry(t, true)
})

async function failedLinkRetry(t, cancelDuringOpen) {
  t.timeout(120000)
  const tn = await testnet(t)
  const a = await makeCore(t, tn)
  const b = await makeCore(t, tn, { joinWritableTimeoutMs: 50 })
  await a.ensurePersonalSpace()
  const original = await b.ensurePersonalSpace()
  const originalId = original.id
  const originalPerson = b.personId
  const Space = require('../lib/space')
  const open = Space.prototype.open
  if (cancelDuringOpen) {
    Space.prototype.open = function () {
      const opening = open.call(this)
      if (this.keyHex === personalOf(a).id)
        setImmediate(() => {
          b.joinCancel().catch((err) => t.fail(err.message))
        })
      return opening
    }
    t.teardown(() => {
      Space.prototype.open = open
    })
  }
  const requests = []
  a.on('event', (n, d) => {
    if (n === 'link.request') requests.push(d)
  })
  const lnk = await a.accountLinkCreate()
  // Let blind pairing confirm, then take the grantor offline before the new
  // space can download its device.add. The injectable timeout exercises onError.
  const joinDiscovery = b._joinDiscovery.bind(b)
  const register = b._registerSpace.bind(b)
  let suspending
  b._joinDiscovery = (space) => {
    if (space.id === originalId) joinDiscovery(space)
  }
  b._registerSpace = (space) => {
    register(space)
    if (space.id !== originalId) {
      for (const conn of b.conns) conn.destroy()
      suspending = a.swarm.suspend()
    }
  }
  const joining = guard(b.accountLinkJoin({ code: lnk.code }))
  await waitFor(() => requests.length > 0)
  await a.linkRespond({ linkId: lnk.linkId, requestId: requests[0].requestId, allow: true })
  let err
  try {
    await joining
  } catch (e) {
    err = e
  }
  Space.prototype.open = open
  t.is(err && err.code, cancelDuringOpen ? 'JOIN_CANCELLED' : 'JOIN_TIMEOUT')
  t.is(b.personId, originalPerson, 'original identity restored')
  t.alike([...b.spaces.keys()], [originalId], 'only the original Personal remains')
  t.is(b.registry.entries().length, 1, 'half-joined registry entry removed')
  t.ok(await b.account.isFresh(), 'device is fresh again')
  b._joinDiscovery = joinDiscovery
  b._registerSpace = register
  b.joinWritableTimeoutMs = 30000
  // The forced timeout may fire while the swarm is still shutting down.
  // Finish both transitions before the next link starts discovery.
  await suspending
  await a.swarm.resume()
  a.account.refresh()
  requests.length = 0
  const retryLink = await a.accountLinkCreate()
  const retry = guard(b.accountLinkJoin({ code: retryLink.code }))
  await waitFor(() => requests.length > 0)
  await a.linkRespond({ linkId: retryLink.linkId, requestId: requests[0].requestId, allow: true })
  await retry
  t.is(b.personId, a.personId, 'retry links successfully')
  t.is(b.spaces.size, 1)
}

test('account: restart distinguishes an interrupted adoption from an adopted restore', async function (t) {
  t.timeout(60000)
  const storageDir = await tmp(t)
  let core = new SpacesCore({ storageDir, bootstrap: [] })
  await core.open()
  await core.ensurePersonalSpace()
  const ownPerson = core.personId
  await core.close()
  const file = path.join(storageDir, 'account.json')
  fs.writeFileSync(file, JSON.stringify({ restore: { state: 'adopting', target: 'ab'.repeat(32) } }))
  core = new SpacesCore({ storageDir, bootstrap: [] })
  await core.open()
  t.is((await core.account.status()).account.state, 'interrupted', 'crash before adopt is visible')
  t.is(core.personId, ownPerson)
  t.absent(core.account._retryTimer, 'does not retry under the wrong identity')
  await core.account.restoreCancel()
  t.is((await core.account.status()).account.state, 'ready')
  t.ok(await core.account.isFresh())
  const words = (await core.account.phraseGet()).words
  await core.account.restore({ words })
  core.account.data.restore.state = 'adopting'
  core.account.save()
  await core.close()
  core = new SpacesCore({ storageDir, bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  t.is((await core.account.status()).account.state, 'waiting-for-devices', 'adopted identity resumes waiting')
  t.is(core.spaces.size, 0, 'no replacement Personal is created')
  core.account.data.restore.state = 'cancelling'
  core.account.save()
  await core.close()
  core = new SpacesCore({ storageDir, bootstrap: [] })
  await core.open()
  t.is((await core.account.status()).account.state, 'ready', 'restart finishes an interrupted cancellation')
  t.ok(await core.account.isFresh())
})

test('account: repeated grants reuse Personal and cancel removes the ghost device', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const a = await makeCore(t, tn)
  const pa = await a.ensurePersonalSpace()
  const c = await makeCore(t, tn)
  const shared = await a.createSharedSpace('Restore cancellation')
  // Hold the downloading state so cancellation can be tested after device.add.
  c.account._watchRestore = () => {}
  await c.account.restore({ words: (await a.account.phraseGet()).words, deviceName: 'Cancelled PC' })
  await waitFor(() => personalOf(c) && personalOf(c).writable, 60000)
  const pc = personalOf(c)
  const writer = pc.myWriter
  const grant = { key: pa.id, encryptionKey: pa.encryptionKeyHex }
  c.account.data.restore.state = 'waiting' // simulates restart before the state save
  await Promise.all([c.account._onGrant({}, grant), c.account._onGrant({}, grant)])
  t.is(personalOf(c), pc, 'registered space is reused')
  t.is(c.registry.entries().length, 1, 'only one registry entry')
  t.is((await c.account.status()).account.state, 'restoring')
  const ch = [...a.account.channels].find((ch) => ch.writer === writer && ch.verified)
  t.ok(ch && ch.granted, 'grant is recorded on the authenticated channel')
  let publications = 0
  const publish = a.account.ensureKeysPublished.bind(a.account)
  a.account.ensureKeysPublished = async () => {
    publications++
    await publish()
  }
  await a.account._onMessage(ch, { v: 1, t: 'proof' })
  t.is(publications, 0, 'repeated proof does not republish keys')
  t.is(a.account.presence.get(writer).count, 1, 'repeated proof does not double-count presence')
  await waitFor(async () => {
    await c.account.reconcile()
    return c.spaces.has(shared.id) && c.spaces.get(shared.id).writable
  }, 60000)
  await c.account.restoreCancel()
  await waitFor(async () => (await reader.getDevice(pa.view, writer)).status === 'removed', 30000)
  t.absent(
    (await a.account.status()).devices.some((d) => d.deviceId === writer),
    'cancelled device is no longer listed'
  )
  t.is((await c.account.status()).account.state, 'ready')
  t.ok(await c.account.isFresh(), 'cancel returns to a fresh identity')
  t.is(c.spaces.size, 1, 'cancel drops shared spaces downloaded during restore too')
  await c.account._onGrant({}, grant)
  t.is(c.spaces.size, 1, 'late grant is ignored')
})

test('account: removing a device covers a space that device created', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const { a, b } = await linkPair(t, tn)
  const pa = personalOf(a)
  const pb = personalOf(b)
  const shared = await b.createSharedSpace('Created on B')
  const writer = shared.myWriter
  await waitFor(() => a.spaces.has(shared.id) && a.spaces.get(shared.id).writable, 60000)
  await waitFor(
    async () =>
      (await reader.listRequests(pa.view)).some(
        (r) => r.writer === pb.myWriter && r.spaceId === shared.id && r.target === writer
      ),
    30000
  )
  t.pass('creator publishes its writer in the Personal directory')
  await a.account.deviceRemove({ deviceId: pb.myWriter })
  const onA = a.spaces.get(shared.id)
  t.is((await reader.getDevice(onA.view, writer)).status, 'removed', 'creator writer removed from the shared space')
  // Deliver the removal directly as well: a disconnected device can still queue
  // offline edits, but its removed writer cannot author accepted space events.
  const left = shared.store.replicate(true)
  const right = onA.store.replicate(false)
  left.pipe(right).pipe(left)
  t.teardown(() => {
    left.destroy()
    right.destroy()
  })
  await waitFor(async () => (await reader.getDevice(shared.view, writer)).status === 'removed', 30000)
  let err
  try {
    await b.folderCreate({ spaceId: shared.id, name: 'Forbidden' })
  } catch (e) {
    err = e
  }
  t.ok(err && ['REMOVED', 'NOT_WRITABLE'].includes(err.code), 'removed device cannot write the space it created')
})

test('account: key consumption retries a failed request before registering a space', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const { a, b } = await linkPair(t, tn)
  b.account.stop()
  const p = personalOf(b)
  const shared = await a.createSharedSpace('Retry request')
  await a.account.ensureKeysPublished()
  await waitFor(async () => (await reader.listKeys(p.view)).some((k) => k.spaceId === shared.id), 30000)
  const write = p.write.bind(p)
  let fail = true
  let requestWritten = false
  p.write = async (type, fields) => {
    if (type === 'device.request' && fields.spaceId === shared.id && fail) {
      fail = false
      throw new Error('injected request failure')
    }
    const result = await write(type, fields)
    if (type === 'device.request' && fields.spaceId === shared.id) requestWritten = true
    return result
  }
  await b.account._consumeKeys(p)
  t.absent(b.spaces.has(shared.id), 'failed request leaves no registered space')
  t.is(b.registry.entries().length, 1, 'failed request leaves no registry entry')
  let requestBeforeRegister = false
  const register = b._registerSpace.bind(b)
  b._registerSpace = (space) => {
    if (space.id === shared.id) requestBeforeRegister = requestWritten
    register(space)
  }
  await b.account._consumeKeys(p)
  const opened = b.spaces.get(shared.id)
  t.ok(opened, 'retry opens the space')
  const requests = await reader.listRequests(p.view)
  t.ok(
    requestBeforeRegister &&
      requests.some((r) => r.spaceId === shared.id && r.writer === p.myWriter && r.target === opened.myWriter),
    'request exists before registration'
  )
  await waitFor(() => opened.writable, 60000)
  t.pass('requested writer becomes writable')
})

test('account: blocked nets lift only for active devices of this account', async function (t) {
  const AccountManager = require('../lib/account-manager')
  const { fakeView } = require('./helpers')
  const K = require('../lib/keys')
  const person = '11'.repeat(32)
  const net = '22'.repeat(32)
  const view = fakeView()
  const manager = new AccountManager({ storageDir: '.', personId: person, conns: new Set(), spaces: new Map() })
  manager.resolvePersonal = async () => ({ view })
  await view.put(K.device('old'), { person, status: 'removed', net })
  await view.put(K.device('foreign'), { person: '33'.repeat(32), status: 'active', net })
  await manager._refreshBlocked()
  t.ok(manager.blocked.has(net), 'another account cannot lift the block')
  await view.put(K.device('inactive'), { person, status: 'removed', net })
  await manager._refreshBlocked()
  t.ok(manager.blocked.has(net), 'another removed record cannot lift the block')
  await view.put(K.device('new'), { person, status: 'active', net })
  await manager._refreshBlocked()
  t.absent(manager.blocked.has(net), 'active re-add on the same computer lifts the block')
})

test('account: existing unwritable spaces recover a missing directory request', async function (t) {
  const AccountManager = require('../lib/account-manager')
  const { fakeView } = require('./helpers')
  const K = require('../lib/keys')
  const view = fakeView()
  const spaceId = '44'.repeat(32)
  const writer = '55'.repeat(32)
  const shared = { id: spaceId, myWriter: writer, writable: false }
  const p = {
    view,
    myWriter: '66'.repeat(32),
    async write(type, fields) {
      t.is(type, 'device.request')
      await view.put(K.req(this.myWriter, fields.spaceId), { ...fields, writer: this.myWriter })
    }
  }
  await view.put(K.keys(spaceId), { spaceId })
  const manager = new AccountManager({ storageDir: '.', spaces: new Map([[spaceId, shared]]), isRemoving: () => false })
  await manager._consumeKeys(p)
  const requests = await reader.listRequests(view)
  t.is(requests.length, 1)
  t.is(requests[0].target, writer, 'the already opened writer is requested')
  p.write = async () => {
    t.fail('an existing request must not be rewritten')
  }
  await manager._consumeKeys(p)
})

test('account: a failed restore zeroes its seed; a join never adopts a sent seed', async function (t) {
  const AccountManager = require('../lib/account-manager')
  const wordsToSeed = A.wordsToSeed
  const captured = []
  const identity = crypto.keyPair()
  const manager = new AccountManager({ storageDir: '.' })
  manager.assertFresh = async () => {
    throw new Error('not fresh')
  }
  try {
    A.wordsToSeed = () => {
      const seed = b4a.alloc(32, 7)
      captured.push(seed)
      return seed
    }
    let err
    try {
      await manager.restore({ words: [] })
    } catch (e) {
      err = e
    }
    t.is(err && err.message, 'not fresh')
    t.ok(
      captured.pop().every((byte) => byte === 0),
      'restore wipes the decoded seed even before adoption'
    )
    const core = {
      identity,
      spaces: new Map(),
      registry: { entries: () => [] },
      account: {
        assertFresh: async () => {},
        adoptSeed: async (seed) => {
          captured.push(seed)
        }
      },
      _joinSpace: async () => {
        t.fail('a seed-only link must not start a join')
      }
    }
    err = null
    try {
      await SpacesCore.prototype._joinAccount.call(core, { account: { seed: 'ab'.repeat(32) } })
    } catch (e) {
      err = e
    }
    t.ok(err, 'a link message that carries only a seed is refused')
    t.is(captured.length, 0, 'the sent seed is never adopted')
  } finally {
    A.wordsToSeed = wordsToSeed
  }
})

test('deviceKind: maps the stored platform to a device kind', function (t) {
  const table = [
    ['windows', 'desktop'],
    ['linux', 'desktop'],
    ['macos', 'desktop'],
    ['android', 'phone'],
    ['ios', 'phone'],
    ['server', 'server'],
    ['watch', 'unknown'],
    [undefined, 'unknown'],
    ['', 'unknown']
  ]
  for (const [platform, kind] of table) {
    t.is(SpacesCore.deviceKind(platform), kind, `${String(platform)} -> ${kind}`)
  }
})

test('account: a server device links as kind server with the default label "Always-on server"', async function (t) {
  t.timeout(240000)
  const tn = await testnet(t)
  const { a, b, request } = await linkPair(t, tn, {}, { platform: 'server' }, { deviceName: undefined })
  t.is(b.platform, 'server')
  t.is(request.deviceLabel, 'Always-on server', 'the link request carries the default server label')

  await waitFor(async () => {
    const st = await a.account.status()
    const dev = st.devices.find((d) => d.platform === 'server')
    return dev && dev.name === 'Always-on server' && dev.kind === 'server'
  }, 60000)

  // both cores list the server device with kind 'server' and the default label
  for (const [core, thisDevice] of [
    [a, false],
    [b, true]
  ]) {
    const st = await core.account.status()
    t.is(st.devices.length, 2, 'two devices listed')
    const server = st.devices.find((d) => d.platform === 'server')
    t.ok(server, 'the server device is listed')
    t.is(server.kind, 'server', 'kind is server')
    t.is(server.name, 'Always-on server', 'default server label')
    t.is(server.thisDevice, thisDevice, 'thisDevice flag')
  }

  // kind also travels through devices()
  const { devices } = await a.account.devices()
  t.is(devices.find((d) => d.platform === 'server').kind, 'server', 'kind present in devices()')

  // the linking (windows) device is a desktop and keeps its label
  const stA = await a.account.status()
  const own = stA.devices.find((d) => d.thisDevice)
  t.is(own.platform, 'windows')
  t.is(own.kind, 'desktop', 'windows device kind is desktop')
  t.is(own.name, 'Windows PC', 'windows device label unchanged')
})

test('account: default labels for other platforms are unchanged', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [], platform: 'windows' })
  await core.open()
  t.teardown(() => core.close())
  await core.ensurePersonalSpace()
  const st = await core.account.status()
  t.is(st.deviceName, 'Windows PC', 'windows default device name')
  const me = st.devices.find((d) => d.thisDevice)
  t.ok(me, 'own device is listed')
  t.is(me.name, 'Windows PC', 'windows device keeps the Windows PC label')
  t.is(me.platform, 'windows')
  t.is(me.kind, 'desktop', 'windows device kind is desktop')
})
