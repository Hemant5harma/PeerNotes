const test = require('brittle')
const tmp = require('test-tmp')
const SpacesCore = require('../lib/core')
const reader = require('../lib/reader')
const { testnet, waitFor } = require('./helpers')

const POLL_MS = 200

async function openCore(t, tn, storageDir, opts = {}) {
  const core = new SpacesCore({
    storageDir: storageDir || (await tmp(t)),
    bootstrap: tn.bootstrap,
    removalPollMs: POLL_MS,
    ...opts
  })
  await core.open()
  t.teardown(() => core.close())
  return core
}

// Cores in the store that hold data. Corestore also keeps a few empty placeholder
// cores (length 0) that Autobase opens and drops while joining; they carry no data.
async function coreCount(core) {
  let n = 0
  for await (const discoveryKey of core.store.list()) {
    const c = core.store.get({ discoveryKey, active: false })
    await c.ready()
    if (c.length > 0) n++
    await c.close()
  }
  return n
}

async function sharedPair(t, tn, { aDir, bDir } = {}) {
  const a = await openCore(t, tn, aDir)
  const b = await openCore(t, tn, bDir)
  const shared = await a.createSharedSpace('Shared')
  const spaceId = shared.id
  const invite = await a.createInvite({ spaceId, role: 'editor' })
  await b.joinSpace({ invite: invite.invite })
  await waitFor(() => b.spaces.get(spaceId) && b.spaces.get(spaceId).writable, 60000)
  return { a, b, spaceId }
}

async function failure(fn) {
  try {
    await fn()
  } catch (err) {
    return err
  }
  return null
}

async function personStatus(core, spaceId, personId) {
  const space = core.spaces.get(spaceId)
  const person = space && (await reader.getPerson(space.view, personId))
  return person ? person.status : space ? null : 'removed'
}

test('leave: member leaves, data is purged from disk, peer sees removal', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const { a, b, spaceId } = await sharedPair(t, tn)
  await waitFor(async () => (await coreCount(b)) > 0)
  const entry = b.registry._reg.notebooks.find((n) => n.key === spaceId)
  t.ok(entry, 'B has a registry entry before leaving')

  await b.spaceLeave({ spaceId })
  t.alike(
    (await b.listSpaces()).filter((s) => s.spaceId === spaceId),
    [],
    'space hidden from B spaces.list at once'
  )
  t.ok(!b.spaces.has(spaceId), 'B no longer has the live space')

  await waitFor(() => !b.isRemoving(spaceId))
  t.ok(!b.registry._reg.notebooks.some((n) => n.key === spaceId), 'registry entry removed')
  t.is(b.registry.loadSecret(entry.localId), null, 'secret file removed')
  t.is(await coreCount(b), 0, 'every core of the space is purged from the store')

  await waitFor(async () => (await personStatus(a, spaceId, b.personId)) === 'removed')
  t.pass('A sees B removed')
})

test('delete: admin deletes for everyone, data purged, peer becomes read-only', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const { a, b, spaceId } = await sharedPair(t, tn)

  await a.spaceDelete({ spaceId })
  t.alike(
    (await a.listSpaces()).filter((s) => s.spaceId === spaceId),
    [],
    'space hidden from A spaces.list'
  )

  await waitFor(() => !a.isRemoving(spaceId))
  t.is(await coreCount(a), 0, 'A purged every core')
  await waitFor(async () => (await personStatus(b, spaceId, b.personId)) === 'removed')
  t.pass('B member removed')
})

test('leave while offline: hidden and pending, purged once a peer connects, resumes after restart', async function (t) {
  t.timeout(180000)
  const tn = await testnet(t)
  const aDir = await tmp(t)
  const bDir = await tmp(t)
  const { a, b, spaceId } = await sharedPair(t, tn, { aDir, bDir })
  const aPerson = a.personId
  const bPerson = b.personId
  await a.close()

  const res = await b.spaceLeave({ spaceId })
  t.is(res.pending, true, 'no peer online: pending')
  t.alike(
    (await b.listSpaces()).filter((s) => s.spaceId === spaceId),
    [],
    'hidden from the list'
  )
  const entry = b.registry._reg.notebooks.find((n) => n.key === spaceId)
  t.is(entry.pendingRemoval.kind, 'leave', 'registry marks the pending removal')
  t.ok(entry.pendingRemoval.since > 0, 'with a start time')
  const before = await coreCount(b)
  await new Promise((resolve) => setTimeout(resolve, POLL_MS * 3))
  t.is(await coreCount(b), before, 'data kept while nobody has the event')

  await b.close()
  const b2 = await openCore(t, tn, bDir)
  t.ok(b2.isRemoving(spaceId), 'removal resumed after restart')
  t.ok(!b2.spaces.has(spaceId), 'still hidden after restart')
  t.is(b2.registry._reg.notebooks.find((n) => n.key === spaceId).pendingRemoval.kind, 'leave', 'marker persisted')

  const a2 = await openCore(t, tn, aDir)
  await waitFor(() => !b2.isRemoving(spaceId), 90000)
  t.is(await coreCount(b2), 0, 'purged after a peer received the event')
  await waitFor(async () => (await personStatus(a2, spaceId, bPerson)) === 'removed', 60000)
  t.is(await personStatus(a2, spaceId, aPerson), 'active', 'A is untouched')
})

test('delete while offline stays pending until a member is reached', async function (t) {
  t.timeout(180000)
  const tn = await testnet(t)
  const bDir = await tmp(t)
  const { a, b, spaceId } = await sharedPair(t, tn, { bDir })
  await b.close()

  t.is((await a.spaceDelete({ spaceId })).pending, true, 'pending while B is offline')
  t.ok(a.isRemoving(spaceId), 'still held')
  const b2 = await openCore(t, tn, bDir)
  await waitFor(() => !a.isRemoving(spaceId), 90000)
  t.is(await coreCount(a), 0, 'purged after B received the removal')
  await waitFor(async () => (await personStatus(b2, spaceId, b2.personId)) === 'removed', 60000)
  t.pass('B was removed')
})

test('removed members automatically drop and purge their local space', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const { a, b, spaceId } = await sharedPair(t, tn)
  await a.memberRemove({ spaceId, person: b.personId })
  await waitFor(() => !b.spaces.has(spaceId) && !b.isRemoving(spaceId))
  t.is(await coreCount(b), 0, 'removed copy purged automatically')
})

test('non-owner delete is refused with OWNER_ONLY and keeps the space', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const { b, spaceId } = await sharedPair(t, tn)
  const err = await failure(() => b.spaceDelete({ spaceId }))
  t.is(err && err.code, 'OWNER_ONLY', 'refused with OWNER_ONLY')
  t.is(
    err && err.message,
    'Only the space owner can delete this space. You can leave it instead.',
    'with the agreed message'
  )
  t.ok(b.spaces.has(spaceId), 'space untouched')
  t.ok(!b.registry._reg.notebooks.find((n) => n.key === spaceId).pendingRemoval, 'nothing marked')
})

test('last admin cannot leave while others remain; a solo admin can', async function (t) {
  t.timeout(60000)
  const tn = await testnet(t)
  const core = await openCore(t, tn)
  const shared = await core.createSharedSpace('Shared')
  const spaceId = shared.id
  await core.memberAdd({ spaceId, person: '22'.repeat(32), role: 'editor', displayName: 'Ana' })
  const err = await failure(() => core.spaceLeave({ spaceId }))
  t.is(err && err.code, 'LAST_ADMIN', 'last-admin leave refused')
  t.ok(core.spaces.has(spaceId), 'space kept')

  const solo = await core.createSharedSpace('Solo')
  t.is((await core.spaceLeave({ spaceId: solo.id })).pending, false, 'solo admin leave finishes at once')
  t.ok(!core.spaces.has(solo.id), 'solo space gone')
})

test('personal spaces: the account Personal space is protected, others can be deleted', async function (t) {
  t.timeout(60000)
  const tn = await testnet(t)
  const core = await openCore(t, tn)
  const primary = await core.ensurePersonalSpace({ seed: false })
  await t.exception(() => core.spaceLeave({ spaceId: primary.id }), /personal space/, 'leave refused')
  await t.exception(
    () => core.spaceDelete({ spaceId: primary.id }),
    /personal space/,
    'delete of the account space refused'
  )

  const other = await core.createPersonalSpace('Scratch', { folder: true })
  const before = await coreCount(core)
  t.is((await core.spaceDelete({ spaceId: other.id })).pending, false, 'secondary personal space deleted')
  t.ok((await coreCount(core)) < before, 'its cores are purged')
  t.alike(
    (await core.listSpaces()).map((s) => s.spaceId),
    [primary.id],
    'only the account space is left'
  )
})

// A (existing) links B (fresh) with the 8-digit code.
async function linkPair(t, tn) {
  const a = await openCore(t, tn, null, { platform: 'windows' })
  const b = await openCore(t, tn, null, { platform: 'windows' })
  await a.ensurePersonalSpace()
  await b.ensurePersonalSpace()
  const requests = []
  a.on('event', (n, d) => {
    if (n === 'link.request') requests.push(d)
  })
  const lnk = await a.accountLinkCreate()
  const joining = b.accountLinkJoin({ code: lnk.code, deviceName: 'Second device' })
  joining.catch(() => {})
  await waitFor(() => requests.length > 0, 60000)
  await a.linkRespond({ linkId: lnk.linkId, requestId: requests[0].requestId, allow: true })
  await joining
  return { a, b }
}

test('account: leaving on one device removes the space from the other device and it never comes back', async function (t) {
  t.timeout(240000)
  const tn = await testnet(t)
  const { a, b } = await linkPair(t, tn)
  await waitFor(async () => (await a.account.status()).devices.length === 2, 60000)
  const shared = await a.createSharedSpace('Team')
  await waitFor(() => b.spaces.has(shared.id) && b.spaces.get(shared.id).writable, 120000)

  await a.spaceLeave({ spaceId: shared.id })
  t.ok(!a.spaces.has(shared.id), 'gone on A')
  await waitFor(() => !b.spaces.has(shared.id) && !b.isRemoving(shared.id), 120000)
  t.ok(!b.registry._reg.notebooks.some((n) => n.key === shared.id), 'gone on B (registry)')

  await new Promise((resolve) => setTimeout(resolve, 8000))
  t.ok(!a.spaces.has(shared.id) && !b.spaces.has(shared.id), 'not re-added by the account keys')
  const keys = await reader.listKeys(a.account.personal().view)
  t.alike(
    keys.filter((k) => k.spaceId === shared.id),
    [],
    'keys entry unpublished'
  )
})

test('non-owner admin delete fails before writing any event', async function (t) {
  t.timeout(60000)
  const tn = await testnet(t)
  const { a, b, spaceId } = await sharedPair(t, tn)
  await a.memberUpdate({ spaceId, person: b.personId, role: 'admin', displayName: '' })
  await waitFor(async () => (await b.spaces.get(spaceId).myRole()) === 'admin')
  const space = b.spaces.get(spaceId)
  const before = space.base.local.length
  const err = await failure(() => b.spaceDelete({ spaceId }))
  t.is(err && err.code, 'OWNER_ONLY')
  t.is(space.base.local.length, before, 'nothing appended')
  t.ok(b.spaces.has(spaceId), 'space kept')
})

test('removal waits for async live close before purging, including concurrent checks', async function (t) {
  t.timeout(60000)
  const tn = await testnet(t)
  const core = await openCore(t, tn)
  const space = await core.createSharedSpace('Closing')
  const spaceId = space.id
  const beforeClose = space._beforeClose
  const releases = []
  let closing = false
  space._beforeClose = async () => {
    closing = true
    await new Promise((resolve) => {
      releases.push(resolve)
    })
    await beforeClose()
  }
  const leaving = core.spaceLeave({ spaceId })
  await waitFor(() => closing)
  let checked = false
  const checking = core._tryFinishRemoval(space).then(() => {
    checked = true
  })
  const closingAgain = space.close()
  await new Promise((resolve) => setTimeout(resolve, 50))
  t.absent(checked, 'a second check cannot skip the in-flight close')
  t.ok(
    core.registry._reg.notebooks.some((entry) => entry.key === spaceId),
    'registry retained until close completes'
  )
  t.is(releases.length, 1, 'concurrent close shares the same teardown')
  for (const release of releases) release()
  await Promise.all([leaving, checking, closingAgain])
  t.absent(core.isRemoving(spaceId), 'removal finished once')
  t.is(await coreCount(core), 0, 'no sessions survive the purge')
})

test('space close can retry a failed pending flush', async function (t) {
  t.timeout(60000)
  const tn = await testnet(t)
  const core = await openCore(t, tn)
  const space = await core.createSharedSpace('Retry close')
  const beforeClose = space._beforeClose
  let fail = true
  space._beforeClose = async () => {
    if (fail) throw new Error('injected flush failure')
    await beforeClose()
  }
  await t.exception(() => space.close(), /injected flush failure/)
  t.absent(space.closing, 'failed flush leaves the space open')
  fail = false
  await core.spaceLeave({ spaceId: space.id })
  t.is(await coreCount(core), 0, 'a later close completes and purges safely')
})
