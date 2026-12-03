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

// Linked devices share one person and Personal space. Linked devices get their own key and a
// certificate chain instead of the account seed.

const hexOf = (b) => b4a.toString(b, 'hex')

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

function personalOf(core) {
  for (const s of core.spaces.values()) if (s._isPersonal) return s
  return null
}

// `from` (an account device) links the fresh device `to` with the 8-digit code.
async function link(t, from, to, deviceName = 'Linked device') {
  await to.ensurePersonalSpace()
  const requests = []
  const onEvent = (n, d) => {
    if (n === 'link.request') requests.push(d)
  }
  from.on('event', onEvent)
  const lnk = await from.accountLinkCreate()
  const joining = guard(to.accountLinkJoin({ code: lnk.code, deviceName }))
  await waitFor(() => requests.length > 0, 60000)
  const answer = await from.linkRespond({ linkId: lnk.linkId, requestId: requests[0].requestId, allow: true })
  await joining
  from.off('event', onEvent)
  return answer
}

async function online(core, other) {
  const writer = personalOf(other).myWriter
  await waitFor(async () => (await core.account.status()).devices.some((d) => d.deviceId === writer && d.online), 60000)
}

test('device keys: certificate chains', function (t) {
  const root = crypto.keyPair()
  const d1 = crypto.keyPair()
  const d2 = crypto.keyPair()
  const person = hexOf(root.publicKey)
  const w1 = '11'.repeat(32)
  const w2 = '22'.repeat(32)
  const chain = [A.issueCert(root, person, hexOf(d1.publicKey), w1), A.issueCert(d1, person, hexOf(d2.publicKey), w2)]
  t.is(A.verifyChain(chain, person, () => true).writer, w2, 'valid two-link chain')
  t.is(A.verifyChain(chain, person, () => null).writer, w2, 'unknown writers do not reject')
  t.is(
    A.verifyChain(chain, person, (w) => w !== w1),
    null,
    'a removed intermediate device cancels the chain'
  )
  t.is(A.verifyChain([chain[1]], person, null), null, 'must start at the person')
  t.is(A.verifyChain(chain, hexOf(d1.publicKey), null), null, 'wrong person')
  t.is(A.verifyChain([{ ...chain[0], writer: w2 }], person, null), null, 'writer is signed')
  t.is(A.verifyChain([], person, null), null, 'empty chain')
  const long = [chain[0]]
  let issuer = d1
  for (let i = 0; i < 4; i++) {
    const k = crypto.keyPair()
    long.push(A.issueCert(issuer, person, hexOf(k.publicKey), w1))
    issuer = k
  }
  t.is(A.verifyChain(long, person, null), null, 'longer than 4 is refused')
  t.is(A.hasSeed({ publicKey: root.publicKey, secretKey: null }), false)
  t.is(A.hasSeed(root), true)
})

test('device keys: a linked device never gets the seed, syncs, and cannot show the phrase', async function (t) {
  t.timeout(240000)
  const tn = await testnet(t)
  const a = await makeCore(t, tn)
  const b = await makeCore(t, tn)
  await a.ensurePersonalSpace()
  await link(t, a, b)
  t.is(b.personId, a.personId, 'same person')
  t.is(b.identity.secretKey, null, 'no account secret in memory')
  const file = JSON.parse(fs.readFileSync(path.join(b.storageDir, 'secrets', 'identity.json'), 'utf8'))
  t.alike([file.v, file.noSecret, file.publicKey], [3, true, a.personId], 'identity file is public-only')
  t.is(b.account.data.chain.length, 1)
  t.is(b.account.data.chain[0].writer, personalOf(b).myWriter, 'certificate names this writer')

  const d = createDispatcher(() => b)
  t.is((await d.handle('account.showPhrase', { confirm: true })).error.code, 'NO_ACCOUNT_KEY')
  t.is((await d.handle('account.recoveryFile.create', { password: 'long enough pw' })).error.code, 'NO_ACCOUNT_KEY')
  t.is((await d.handle('account.status', {})).result.hasAccountKey, false)
  t.is((await createDispatcher(() => a).handle('account.status', {})).result.hasAccountKey, true)

  await online(a, b)
  await online(b, a)
  t.pass('both devices prove themselves on the account channel')

  // notes sync both ways
  const pa = personalOf(a)
  const folders = await a.foldersList({ spaceId: pa.id })
  const n = await a.noteCreateText({ spaceId: pa.id, folderId: folders[0].folderId, name: 'From A', text: 'hello b' })
  await waitFor(async () => (await b.notesList({ spaceId: pa.id })).some((x) => x.noteId === n.noteId), 60000)
  t.pass('notes reach the linked device')

  // restart keeps the public-only identity and the chain
  const dir = b.storageDir
  await b.close()
  const b2 = await makeCore(t, tn, { storageDir: dir })
  t.is(b2.personId, a.personId)
  t.is(b2.identity.secretKey, null)
  await online(a, b2)
  t.pass('restarted linked device still proves itself')
})

test('device keys: an account link without a device key is refused', async function (t) {
  const tn = await testnet(t)
  const a = await makeCore(t, tn)
  await a.ensurePersonalSpace()
  for (const pending of [{}, { deviceKey: 'aa'.repeat(32) }, { writer: 'bb'.repeat(32) }]) {
    await t.exception(() => a._accountLinkPayload(null, {}, pending), /did not send a device key/)
  }
  t.is(a.account.hasSeed, true, 'the approving device keeps its seed')
})

test('device keys: removing a linked device cancels its proofs', async function (t) {
  t.timeout(240000)
  const tn = await testnet(t)
  const a = await makeCore(t, tn)
  const b = await makeCore(t, tn)
  await a.ensurePersonalSpace()
  await link(t, a, b)
  await online(a, b)
  const bWriter = personalOf(b).myWriter
  const chain = b.account.data.chain
  t.ok(await a.account._verifyDeviceChain(chain, bWriter), 'valid while active')
  t.absent(await a.account._verifyDeviceChain(chain, personalOf(a).myWriter), 'cannot claim another writer')

  await a.account.stopSyncing({ deviceId: bWriter })
  t.absent(await a.account._verifyDeviceChain(chain, bWriter), 'refused once removed')
  const st = await a.account.status()
  t.absent(
    st.devices.some((d) => d.deviceId === bWriter),
    'removed device no longer listed'
  )
})

test('device keys: remove the account key from a seed holder', async function (t) {
  t.timeout(240000)
  const tn = await testnet(t)
  const a = await makeCore(t, tn)
  const b = await makeCore(t, tn)
  await a.ensurePersonalSpace()
  await b.ensurePersonalSpace()
  // b becomes a second seed holder through a phrase restore while a is online
  const words = (await a.account.phraseGet()).words
  await b.account.restore({ words, deviceName: 'Second' })
  await waitFor(async () => (await b.account.status()).account.state === 'ready', 120000)
  const d = createDispatcher(() => a)

  // a has seen b's identity-signed proof, so a may drop its key even without a saved phrase
  await a.account.status()
  await waitFor(() => a.account.data.seedWriters.includes(personalOf(b).myWriter), 60000)
  const dropped = await d.handle('account.dropAccountKey', {})
  t.is(dropped.ok, true)
  t.alike(dropped.result, { removed: true, hasAccountKey: false })
  t.is(a.identity.secretKey, null)
  t.is(a.account.data.chain[0].writer, personalOf(a).myWriter)
  await online(b, a)
  t.pass('a keeps proving itself with its device key')

  // b is now the only seed holder and the phrase was marked saved by the restore
  const db = createDispatcher(() => b)
  b.account.data.phraseSaved = false
  b.account.data.seedWriters = []
  b.account.save()
  const pb = personalOf(b)
  await pb.write('settings.put', { key: 'account.phraseSaved', value: false })
  t.is(
    (await db.handle('account.dropAccountKey', {})).error.code,
    'LAST_ACCOUNT_KEY',
    'last seed holder without a saved backup is refused'
  )
  t.ok(A.hasSeed(b.identity))
})

test('device keys: a device linked through another linked device is re-certified by a seed holder', async function (t) {
  t.timeout(300000)
  const tn = await testnet(t)
  const a = await makeCore(t, tn)
  const b = await makeCore(t, tn)
  const c = await makeCore(t, tn)
  await a.ensurePersonalSpace()
  await link(t, a, b, 'Phone')
  await online(a, b)
  await online(b, a)
  await link(t, b, c, 'Tablet')
  t.ok(c.account.data.chain.length >= 1)
  await waitFor(() => c.account.data.chain.length === 1, 90000)
  t.is(c.account.data.chain[0].issuer, a.personId, 'chain now starts and ends at the root')
  await online(a, c)
  t.pass('re-certified device proves itself')
})

test('device keys: phrase restore works while only a linked device is online', async function (t) {
  t.timeout(300000)
  const tn = await testnet(t)
  const a = await makeCore(t, tn)
  const b = await makeCore(t, tn)
  const pa = await a.ensurePersonalSpace()
  const folders = await a.foldersList({ spaceId: pa.id })
  const n = await a.noteCreateText({ spaceId: pa.id, folderId: folders[0].folderId, name: 'Keep', text: 'kept' })
  const words = (await a.account.phraseGet()).words
  await link(t, a, b)
  await waitFor(async () => (await b.notesList({ spaceId: pa.id })).some((x) => x.noteId === n.noteId), 60000)
  await a.close()

  const c = await makeCore(t, tn)
  await c.ensurePersonalSpace()
  await c.account.restore({ words, deviceName: 'Restored' })
  await waitFor(async () => {
    const p = personalOf(c)
    return p && p.writable && (await c.notesList({ spaceId: p.id })).some((x) => x.noteId === n.noteId)
  }, 150000)
  t.is(c.personId, b.personId)
  t.ok(A.hasSeed(c.identity), 'the restored device holds the seed again')
  const dev = await reader.getDevice(personalOf(b).view, personalOf(c).myWriter)
  t.is(dev && dev.status, 'active', 'the linked device granted the restore')
})

// Regression: Autobase's wakeup protocol was never attached to connections, so a restored
// device only found writers named in the indexed state. With the other indexer offline, the
// linked device's newer writes (the device.add for the restored device) never reached it.
test('device keys: every space uses the wakeup protocol the core attaches to its connections', async function (t) {
  const tn = await testnet(t)
  const a = await makeCore(t, tn)
  const b = await makeCore(t, tn)
  const pa = await a.ensurePersonalSpace()
  t.ok(a.wakeup, 'the core owns a wakeup protocol')
  t.is(personalOf(a).base.wakeupProtocol, a.wakeup, 'the Personal space announces through it')
  await link(t, a, b)
  await waitFor(() => personalOf(b) && personalOf(b).id === pa.id, 60000)
  t.is(personalOf(b).base.wakeupProtocol, b.wakeup, 'a space received by linking uses it too')
  t.ok(b.wakeup.muxers.size > 0, 'the connection to the other device carries it')
})

// Regression: a linked device fast-forwarded its Personal space and held only the last view
// blocks. Once the first device went away it could not read notes it had never opened, and a
// write that touched missing blocks (adding a restored device) hung forever.
test('device keys: a linked device keeps a whole copy and reads every note with the first device gone', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const a = await makeCore(t, tn)
  const b = await makeCore(t, tn)
  const pa = await a.ensurePersonalSpace()
  const folders = await a.foldersList({ spaceId: pa.id })
  const notes = []
  for (let i = 0; i < 12; i++) {
    notes.push(
      await a.noteCreateText({ spaceId: pa.id, folderId: folders[0].folderId, name: 'Note ' + i, text: 'body ' + i })
    )
  }
  await link(t, a, b)
  const last = notes[notes.length - 1]
  await waitFor(async () => (await b.notesList({ spaceId: pa.id })).some((x) => x.noteId === last.noteId), 60000)
  const view = personalOf(b).view.core
  t.ok(view.contiguousLength >= personalOf(a).view.core.contiguousLength - 8, 'the view is downloaded, not sparse')
  const spaceId = pa.id // read before closing: a closed space has no id
  await a.close()

  const within = (p, ms) =>
    Promise.race([p, new Promise((resolve, reject) => setTimeout(() => reject(new Error('read hung')), ms))])
  for (let i = 0; i < notes.length; i++) {
    const got = await within(b.noteGet({ spaceId, noteId: notes[i].noteId }), 10000)
    t.is(got.body, 'body ' + i, 'note ' + i + ' reads offline')
  }
})

// Regression: the linked device granted once and then treated the restoring device as done,
// so a grant that was lost left the restore waiting forever.
test('device keys: a restoring device that misses the grant is sent it again', async function (t) {
  t.timeout(180000)
  const tn = await testnet(t)
  const a = await makeCore(t, tn)
  const pa = await a.ensurePersonalSpace()
  const folders = await a.foldersList({ spaceId: pa.id })
  const n = await a.noteCreateText({ spaceId: pa.id, folderId: folders[0].folderId, name: 'Keep', text: 'kept' })
  const words = (await a.account.phraseGet()).words

  const c = await makeCore(t, tn)
  await c.ensurePersonalSpace()
  let grants = 0
  const onGrant = c.account._onGrant.bind(c.account)
  c.account._onGrant = async (ch, m) => {
    if (grants++ === 0) return
    return onGrant(ch, m)
  }
  await c.account.restore({ words, deviceName: 'Restored' })
  await waitFor(async () => {
    const p = personalOf(c)
    return p && p.writable && (await c.notesList({ spaceId: p.id })).some((x) => x.noteId === n.noteId)
  }, 120000)
  t.ok(grants >= 2, 'the first grant was dropped and a later one was accepted')
  // The restore clears itself once the device has announced itself, just after the space opens.
  await waitFor(async () => (await c.account.status()).account.state === 'ready', 60000)
  t.is(c.account.data.restore, null, 'the restore finished')
})
