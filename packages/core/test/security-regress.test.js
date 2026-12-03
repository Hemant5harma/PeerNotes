const test = require('brittle')
const tmp = require('test-tmp')
const createTestnet = require('hyperdht/testnet')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const BlindPairing = require('blind-pairing')
const z32 = require('z32')
const Y = require('yjs')
const SpacesCore = require('../lib/core')
const createDispatcher = require('../lib/dispatcher')
const reader = require('../lib/reader')
const { TABLES } = require('../lib/params')
const A = require('../lib/account')
const { INVITE_PREFIX } = require('../lib/constants')
const { testnet, waitFor } = require('./helpers')

test('pairing: account proof failures leave the live invite usable for an approved account join', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const a = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  const b = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await a.open()
  t.teardown(() => a.close())
  await b.open()
  t.teardown(() => b.close())
  const space = await a.ensurePersonalSpace()
  await b.ensurePersonalSpace()
  const lnk = await a.accountLinkCreate()
  // Read the invite only from the engine's internal link, never the RPC result.
  const internal = a.links.get(lnk.linkId)
  const inviteBytes = z32.decode(internal.inviteText.slice(INVITE_PREFIX.length))
  const inviteId = BlindPairing.decodeInvite(inviteBytes).id
  t.is(b4a.toString(inviteId, 'hex'), internal.inviteId, 'decoded id matches the stored invite id')
  const rec = () => a.registry.loadInvites(space.localId).find((r) => r.inviteId === internal.inviteId)
  const attacker = crypto.keyPair()
  const writer = crypto.keyPair().publicKey
  const head = b4a.concat([a.identity.publicKey, writer])
  const valid = A.signPairProof(a.identity, inviteId, writer)
  const before = await a.membersList({ spaceId: space.id })
  const deviceIds = async () => (await a.account.status()).devices.map((d) => d.deviceId).sort()
  const devicesBefore = await deviceIds()
  const failures = [
    ['no user data', null],
    ['no proof', head],
    ['invalid proof', b4a.concat([head, b4a.alloc(64)])],
    ['wrong writer', b4a.concat([head, A.signPairProof(a.identity, inviteId, crypto.keyPair().publicKey)])],
    ['wrong invite', b4a.concat([head, A.signPairProof(a.identity, crypto.randomBytes(32), writer)])],
    ['wrong signing key', b4a.concat([head, A.signPairProof(attacker, inviteId, writer)])],
    ['wrong person', b4a.concat([attacker.publicKey, writer, valid])],
    ['truncated proof', b4a.concat([head, valid.subarray(1)])]
  ]
  const write = space.write
  let writes = 0
  space.write = function (...args) {
    writes++
    return write.apply(this, args)
  }
  const log = a.log
  const logs = []
  a.log = (...args) => {
    logs.push(args)
    log(...args)
  }
  let confirms = 0
  try {
    for (const [name, userData] of failures) {
      await a._onPairRequest(space, {
        inviteId,
        open: () => userData,
        confirm: () => {
          confirms++
        }
      })
      t.is(rec().usedBy, null, name + ': invite remains unused')
      t.is(writes, 0, name + ': no writes')
      t.is(confirms, 0, name + ': no confirmation or space key')
    }
  } finally {
    space.write = write
    a.log = log
  }
  t.is(
    logs.filter((l) => l[1] === 'pair-request-account-proof-failed').length,
    failures.length,
    'proof failures logged'
  )
  t.alike(await a.membersList({ spaceId: space.id }), before, 'members and devices unchanged')
  t.alike(await deviceIds(), devicesBefore, 'account device list unchanged')
  t.is(await reader.getDevice(space.view, b4a.toString(writer, 'hex')), null, 'attacker never became a writer')

  const requests = []
  a.on('event', (name, data) => {
    if (name === 'link.request') requests.push(data)
  })
  const joining = b.accountLinkJoin({ code: lnk.code })
  joining.catch(() => {})
  await waitFor(() => requests.length === 1, 60000)
  await a.linkRespond({ linkId: lnk.linkId, requestId: requests[0].requestId, allow: true })
  t.is((await joining).spaceId, space.id, 'real account link succeeds with the same invite')
  t.is(b.personId, a.personId, 'real joiner shares the account identity')
  t.ok(b.spaces.get(space.id).writable, 'real joiner is writable')
  t.is(rec().usedBy, b.spaces.get(space.id).myWriter, 'same invite claimed by the real writer')
})

test('pairing: ordinary space invites refuse 128-byte account payloads', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const space = await core.createSharedSpace('Ordinary')
  const invite = await core.createInvite({ spaceId: space.id })
  const inviteId = b4a.from(invite.inviteId, 'hex')
  const identity = crypto.keyPair()
  const writer = crypto.keyPair().publicKey
  const userData = b4a.concat([identity.publicKey, writer, A.signPairProof(identity, inviteId, writer)])
  const before = await core.membersList({ spaceId: space.id })
  let confirmed = false
  await core._onPairRequest(space, {
    inviteId,
    open: () => userData,
    confirm: () => {
      confirmed = true
    }
  })
  t.absent(confirmed, '128-byte payload not confirmed')
  t.alike(await core.membersList({ spaceId: space.id }), before, 'no member or device added')
  t.is(core.registry.loadInvites(space.localId)[0].usedBy, null, 'ordinary invite remains unused')
})

test('Personal space cannot be shared through invites or links; account links still work', async function (t) {
  t.timeout(60000)
  const tn = await testnet(t)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await core.open()
  t.teardown(() => core.close())
  const space = await core.ensurePersonalSpace()
  const d = createDispatcher(() => core)
  // createInvite is the existing RPC name for invite creation.
  for (const method of ['createInvite', 'link.create']) {
    const r = await d.handle(method, { spaceId: space.id, role: 'editor' })
    t.is(r.ok, false, method + ' refused')
    t.is(r.error.code, 'PERSONAL_SPACE')
    t.is(r.error.message, 'Your Personal space cannot be shared')
    t.alike(core.registry.loadInvites(space.localId), [], 'no invite record stored')
    t.is(core.links.size, 0, 'no link created')
  }
  const result = await d.handle('account.link.create', {})
  t.is(result.ok, true, 'account link allowed')
  t.ok(/^\d{4} \d{4}$/.test(result.result.code))
  t.alike(Object.keys(result.result).sort(), ['code', 'expires', 'linkId', 'role'])
  t.is(core.registry.loadInvites(space.localId).length, 1, 'only the account invite stored')
  t.is(core.registry.loadInvites(space.localId)[0].account, true)
})

function yjs(text) {
  const doc = new Y.Doc()
  doc.getText('md').insert(0, text)
  return b4a.toString(Y.encodeStateAsUpdate(doc), 'base64')
}

// A1: a viewer-invite holder presenting an existing admin's personId must not
// get a device attached to that person, and must not be confirmed.
test('pairing: invite cannot attach a device to an existing active person', async function (t) {
  t.timeout(90000)
  const tn = await createTestnet(3)
  const a = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await a.open()
  const b = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await b.open()
  t.teardown(() => a.close())
  t.teardown(() => b.close())
  t.teardown(() => tn.destroy())

  const spaceId = (await a.createSharedSpace('Victim')).id
  const invite = await a.createInvite({ spaceId, role: 'viewer' })

  // Attacker presents A's (admin) personId in the unauthenticated pairing userData.
  b.identity = { ...b.identity, publicKey: a.identity.publicKey }
  const joined = b.joinSpace({ invite: invite.invite }).then(
    () => true,
    () => false
  )
  joined.catch(() => {})

  const aSpace = a.spaces.get(spaceId)
  const adminId = a.personId
  const countDevices = async () =>
    (await reader.listDevices(aSpace.view)).filter((d) => d.person === adminId && d.status === 'active').length
  const before = await countDevices()

  await new Promise((r) => setTimeout(r, 12000))

  t.is(await countDevices(), before, 'no extra device attached to the admin person')
  const rec = a.registry.loadInvites(aSpace.localId).find((i) => i.inviteId)
  t.absent(rec && rec.usedBy, 'invite not marked used')
  t.ok(b._join && !b._join.paired, 'joiner was not confirmed')
  await b.close().catch(() => {})
})

// A8
test('dispatcher: prototype members are not methods', async function (t) {
  const d = createDispatcher(() => null)
  for (const m of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
    const r = await d.handle(m, {})
    t.is(r.ok, false, m)
    t.is(r.error.code, 'UNKNOWN_METHOD', m)
  }
})

// B5
test('dispatcher: search.query sees notes created after the first query', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const d = createDispatcher(() => core)
  await core.ensurePersonalSpace()
  const spaceId = (await d.handle('spaces.list', {})).result[0].spaceId

  const folderId = (await d.handle('folders.create', { spaceId, name: 'F' })).result.folderId
  const n1 = (await d.handle('notes.create', { spaceId, folderId, name: 'First', update: yjs('alpha content') })).result
    .noteId
  t.alike((await d.handle('search.query', { spaceId, query: 'alpha' })).result.noteIds, [n1])

  const n2 = (await d.handle('notes.create', { spaceId, folderId, name: 'Second', update: yjs('zebrawordxyz here') }))
    .result.noteId
  t.alike((await d.handle('search.query', { spaceId, query: 'zebrawordxyz' })).result.noteIds, [n2], 'new note found')
})

// B9 + cross-check
test('params and dispatcher expose the same methods', async function (t) {
  const d = createDispatcher(() => null)
  for (const method of Object.keys(TABLES)) {
    const r = await d.handle(method, {})
    // validation or NOT_READY are fine; UNKNOWN_METHOD means no handler
    t.not(r.error && r.error.code, 'UNKNOWN_METHOD', method + ' has a handler')
  }
})

// C15
test('dispatcher: missing params default to {}', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const d = createDispatcher(() => core)
  await core.ensurePersonalSpace()
  const r = await d.handle('account.profile.set', undefined)
  t.not(r.error && r.error.code, 'INTERNAL', 'no INTERNAL from null params')
})

// B5 follow-up: the index listener must not leak across rebuilds
test('dispatcher: search index does not leak update listeners', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const d = createDispatcher(() => core)
  await core.ensurePersonalSpace()
  const spaceId = (await d.handle('spaces.list', {})).result[0].spaceId
  const folderId = (await d.handle('folders.create', { spaceId, name: 'F' })).result.folderId
  const space = core.spaces.get(spaceId)
  await d.handle('search.query', { spaceId, query: 'x' })
  const base = space.listenerCount('update')
  for (let i = 0; i < 8; i++) {
    await d.handle('notes.create', { spaceId, folderId, name: 'N' + i, update: yjs('word' + i) })
    await d.handle('search.query', { spaceId, query: 'word' + i })
  }
  t.ok(
    space.listenerCount('update') <= base + 1,
    'listener count bounded (' + space.listenerCount('update') + ' vs base ' + base + ')'
  )
})

// A7: compare-and-swap on notes.updateText
test('core: updateText expectedText compare-and-swap', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  await core.ensurePersonalSpace()
  const spaceId = [...core.spaces.keys()][0]
  const { folderId } = await core.folderCreate({ spaceId, name: 'F' })
  const { noteId } = await core.noteCreateText({ spaceId, folderId, name: 'N', text: 'one' })
  const text = async () => (await core.noteGet({ spaceId, noteId })).body

  await t.exception(
    () => core.noteUpdateText({ spaceId, noteId, text: 'two', expectedText: 'stale' }),
    /Note changed/,
    'stale -> CONFLICT'
  )
  try {
    await core.noteUpdateText({ spaceId, noteId, text: 'two', expectedText: 'stale' })
  } catch (e) {
    t.is(e.code, 'CONFLICT')
  }
  t.is(await text(), 'one', 'text unchanged after conflict')

  await core.noteUpdateText({ spaceId, noteId, text: 'two', expectedText: 'one' })
  t.is(await text(), 'two', 'matching expectedText writes')
  await core.noteUpdateText({ spaceId, noteId, text: 'three' })
  t.is(await text(), 'three', 'no expectedText behaves as before')

  // two racers with the same expectedText: exactly one wins
  const r = await Promise.allSettled([
    core.noteUpdateText({ spaceId, noteId, text: 'A', expectedText: 'three' }),
    core.noteUpdateText({ spaceId, noteId, text: 'B', expectedText: 'three' })
  ])
  t.is(r.filter((x) => x.status === 'fulfilled').length, 1, 'only one racer succeeds')
  t.is(r.filter((x) => x.status === 'rejected' && x.reason.code === 'CONFLICT').length, 1, 'the other gets CONFLICT')
})

test('dispatcher: repeated search.build does not leak update listeners', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const d = createDispatcher(() => core)
  await core.ensurePersonalSpace()
  const spaceId = (await d.handle('spaces.list', {})).result[0].spaceId
  const space = core.spaces.get(spaceId)
  await d.handle('search.build', { spaceId })
  const base = space.listenerCount('update')
  for (let i = 0; i < 15; i++) await d.handle('search.build', { spaceId })
  t.ok(
    space.listenerCount('update') <= base + 1,
    'listener count bounded (' + space.listenerCount('update') + ' vs base ' + base + ')'
  )
})

test('link.create RPC ignores account:true', async function (t) {
  t.timeout(60000)
  const tn = await createTestnet(3)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await core.open()
  t.teardown(() => core.close())
  t.teardown(() => tn.destroy())
  const d = createDispatcher(() => core)
  const spaceId = (await core.createSharedSpace('S')).id
  const r = await d.handle('link.create', { spaceId, role: 'viewer', account: true })
  t.ok(r.ok, 'link created')
  const space = core.spaces.get(spaceId)
  const recs = core.registry.loadInvites(space.localId)
  t.ok(recs.length > 0, 'invite record exists')
  t.ok(
    recs.every((i) => !i.account),
    'no account invite created via RPC'
  )
})

test('pairing: shouldRejectExistingPerson matrix', function (t) {
  const f = SpacesCore.shouldRejectExistingPerson
  const base = {
    rec: { usedBy: null },
    writerKey: 'w1',
    personId: 'p1',
    selfPersonId: 'me',
    personActive: true,
    existingDevicePerson: null
  }
  t.is(f({ ...base, personActive: false }), false, 'new person allowed')
  t.is(f(base), true, 'existing active person rejected')
  t.is(f({ ...base, rec: { account: true }, personId: 'me' }), false, 'account invite for self allowed')
  t.is(f({ ...base, rec: { account: true }, personId: 'p1' }), true, 'account invite for other person rejected')
  t.is(f({ ...base, rec: { usedBy: 'w1' }, existingDevicePerson: 'p1' }), false, 'retry by same writer allowed')
  t.is(f({ ...base, rec: { usedBy: 'w1' }, existingDevicePerson: null }), true, 'same writer but no device rejected')
  t.is(
    f({ ...base, rec: { usedBy: 'w1' }, existingDevicePerson: 'other' }),
    true,
    'device bound to other person rejected'
  )
  t.is(
    f({ ...base, writerKey: 'w2', rec: { usedBy: 'w1' }, existingDevicePerson: 'p1' }),
    true,
    'different writer rejected'
  )
})

test('demoted admin closes pairing helper and never sends the space key', async function (t) {
  t.timeout(60000)
  const tn = await testnet(t)
  const a = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  const b = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await a.open()
  await b.open()
  t.teardown(() => a.close())
  t.teardown(() => b.close())
  const shared = await a.createSharedSpace('Demotion')
  const spaceId = shared.id
  const invite = await a.createInvite({ spaceId, role: 'admin' })
  await b.joinSpace({ invite: invite.invite })
  const space = b.spaces.get(spaceId)
  await waitFor(() => !!space.member)
  const secondInvite = await b.createInvite({ spaceId, role: 'editor' })
  const before = space.base.local.length
  let refusal
  try {
    await b.memberRemove({ spaceId, person: a.personId })
  } catch (err) {
    refusal = err
  }
  t.is(refusal && refusal.code, 'OWNER_PROTECTED', 'RPC refuses owner removal')
  t.is(space.base.local.length, before, 'owner refusal appends nothing')
  const helper = space.member
  let closed = false
  const close = helper.close.bind(helper)
  helper.close = async () => {
    closed = true
    return close()
  }
  await a.memberUpdate({ spaceId, person: b.personId, role: 'editor', displayName: '' })
  await waitFor(async () => (await space.myRole()) === 'editor' && !space.member)
  t.ok(closed, 'pairing helper closed on demotion')
  const after = space.base.local.length
  refusal = null
  try {
    await b.memberAdd({ spaceId, person: '51'.repeat(32), role: 'editor' })
  } catch (err) {
    refusal = err
  }
  t.is(refusal && refusal.code, 'NOT_ADMIN', 'demoted RPC refuses membership changes')
  t.is(space.base.local.length, after, 'non-admin refusal appends nothing')
  let confirmed = false
  await b._onPairRequestInner(space, {
    inviteId: b4a.from(secondInvite.inviteId, 'hex'),
    open: () => b4a.from('51'.repeat(32) + '61'.repeat(32), 'hex'),
    confirm: () => {
      confirmed = true
    }
  })
  t.absent(confirmed, 'demoted admin did not disclose space keys')
  t.is(b.registry.loadInvites(space.localId)[0].usedBy, null, 'invite remains unclaimed')
})
