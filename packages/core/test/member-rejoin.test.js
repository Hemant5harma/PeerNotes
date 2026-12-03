const test = require('brittle')
const tmp = require('test-tmp')
const b4a = require('b4a')
const SpacesCore = require('../lib/core')
const reader = require('../lib/reader')
const { testnet, waitFor } = require('./helpers')

async function openCore(t, tn) {
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap, removalPollMs: 200 })
  await core.open()
  t.teardown(() => core.close())
  return core
}

test('removed person can be invited back, rejoins fresh and writes again', async function (t) {
  t.timeout(60000)
  const tn = await testnet(t)
  const a = await openCore(t, tn)
  const b = await openCore(t, tn)
  const b2 = await openCore(t, tn)
  await b.ensurePersonalSpace({ seed: false })
  const requests = []
  b.on('event', (name, data) => {
    if (name === 'link.request') requests.push(data)
  })
  const link = await b.accountLinkCreate()
  const linking = b2.accountLinkJoin({ code: link.code })
  linking.catch(() => {})
  await waitFor(() => requests.length > 0)
  await b.linkRespond({ linkId: link.linkId, requestId: requests[0].requestId, allow: true })
  await linking

  const shared = await a.createSharedSpace('Shared')
  const spaceId = shared.id
  const inv1 = await a.createInvite({ spaceId, role: 'editor' })
  await b.joinSpace({ invite: inv1.invite })
  await waitFor(() => b.spaces.get(spaceId) && b.spaces.get(spaceId).writable)
  const oldWriter = b.spaces.get(spaceId).myWriter
  const oldLocalId = b.spaces.get(spaceId).localId

  const { folderId } = await a.folderCreate({ spaceId, name: 'F', order: 'a0' })
  await waitFor(async () => (await b.foldersList({ spaceId })).length > 0)
  await b.noteCreateText({ spaceId, folderId, name: 'before', order: 'a0', text: 'first' })
  await waitFor(async () => (await a.notesList({ spaceId })).some((n) => n.name === 'before'))

  await waitFor(() => b2.spaces.has(spaceId) && b2.spaces.get(spaceId).writable)
  await a.memberRemove({ spaceId, person: b.personId })
  await waitFor(
    () => !b.spaces.has(spaceId) && !b2.spaces.has(spaceId) && !b.isRemoving(spaceId) && !b2.isRemoving(spaceId)
  )
  t.ok(b.account.data.skipped[spaceId], 'B1 remembers removal')
  t.ok(
    (await reader.listRemovedKeys(b.account.personal().view)).some((k) => k.spaceId === spaceId),
    'account tombstone prevents reopening'
  )
  t.is(a.registry.loadInvites(shared.localId)[0].revoked, true, 'consumed invite revoked')
  let confirmed = false
  const oldRequest = {
    inviteId: b4a.from(inv1.inviteId, 'hex'),
    open: () => b4a.from(b.personId + oldWriter, 'hex'),
    confirm: () => {
      confirmed = true
    }
  }
  await a._onPairRequestInner(shared, oldRequest)
  t.absent(confirmed, 'old invite cannot re-admit removed writer')
  // Even an old invite stored by another admin without the revoke is refused.
  const records = a.registry.loadInvites(shared.localId)
  records[0].revoked = false
  a.registry.saveInvites(shared.localId, records)
  await a._onPairRequestInner(shared, oldRequest)
  t.absent(confirmed, 'removed writer is not an idempotent retry')
  t.is((await reader.getPerson(shared.view, b.personId)).status, 'removed')

  // A deliberate fresh invitation still works.
  const inv2 = await a.createInvite({ spaceId, role: 'editor' })
  const joined = await b.joinSpace({ invite: inv2.invite })
  t.is(joined.spaceId, spaceId, 'join completes instead of ALREADY_JOINED')
  const fresh = b.spaces.get(spaceId)
  t.ok(fresh.localId !== oldLocalId, 'fresh local namespace')
  t.ok(fresh.myWriter !== oldWriter, 'new writer key')
  await waitFor(() => b.spaces.get(spaceId) && b.spaces.get(spaceId).writable)

  await b.noteCreateText({ spaceId, folderId, name: 'after', order: 'a1', text: 'second' })
  await waitFor(async () => (await a.notesList({ spaceId })).some((n) => n.name === 'after'))
  t.pass("P's new note reached the admin")

  const { persons: people } = await a.membersList({ spaceId })
  const mine = people.filter((p) => p.personId === b.personId)
  t.is(mine.length, 1, 'listed once')
  t.is(mine[0].status, 'active')
  const oldDev = await reader.getDevice(a.spaces.get(spaceId).view, oldWriter)
  t.is(oldDev.status, 'removed', 'old device stays removed')
  const newDev = await reader.getDevice(a.spaces.get(spaceId).view, fresh.myWriter)
  t.is(newDev.status, 'active')
})
