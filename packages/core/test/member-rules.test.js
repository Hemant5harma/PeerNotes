const test = require('brittle')
const tmp = require('test-tmp')
const { checkMemberOp } = require('../lib/member-rules')
const SpacesCore = require('../lib/core')
const createDispatcher = require('../lib/dispatcher')
const K = require('../lib/keys')
const { fakeView } = require('./helpers')

const owner = '11'.repeat(32)
const admin = '22'.repeat(32)
const editor = '33'.repeat(32)

test('member rules: owner, admin, self and removed-member matrix', async function (t) {
  const view = fakeView()
  await view.put(K.META, { kind: 'shared', person: owner })
  for (const [personId, role] of [
    [owner, 'admin'],
    [admin, 'admin'],
    [editor, 'editor']
  ]) {
    await view.put(K.person(personId), { personId, role, status: 'active' })
  }
  const check = (actor, type, person, role) => checkMemberOp(view, actor, { type, person, ...(role ? { role } : {}) })
  t.is(await check(editor, 'member.add', '44'.repeat(32), 'editor'), 'not-admin')
  t.is(await check(admin, 'member.add', editor, 'editor'), 'already-known')
  t.is(await check(admin, 'member.remove', owner), 'owner-protected')
  t.is(await check(admin, 'member.update', owner, 'editor'), 'owner-protected')
  t.is(await check(owner, 'member.update', owner, 'editor'), 'owner-protected')
  t.is(await check(admin, 'member.update', editor), 'not-admin', 'name-only update is self only')
  t.is(await check(editor, 'member.update', editor), null)
  t.is(await check(editor, 'member.update', editor, 'editor'), null, 'old same-role names remain valid')
  t.is(await check(editor, 'member.update', editor, 'admin'), 'not-admin')
  await view.put(K.person(editor), { personId: editor, role: 'admin', status: 'active' })
  t.is(await check(admin, 'member.remove', editor), 'owner-only')
  t.is(await check(admin, 'member.update', editor, 'viewer'), 'owner-only')
  t.is(await check(owner, 'member.update', editor, 'viewer'), null)
  await view.put(K.person(owner), { personId: owner, role: 'admin', status: 'removed' })
  t.is(await check(admin, 'member.remove', editor), null, 'admins manage each other once owner left')
  await view.put(K.person(editor), { personId: editor, role: 'admin', status: 'removed' })
  t.is(await check(admin, 'member.update', admin, 'editor'), 'last-admin')
  t.is(await check(admin, 'member.remove', admin), 'last-admin')
  t.is(await check(editor, 'member.add', owner, 'editor'), 'not-a-member')
  t.is(await check(admin, 'member.add', editor, 'editor'), null, 'explicit re-invite is allowed')
})

test('member RPCs return refusals without appending; concurrent duplicate adds are serialized', async function (t) {
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const space = await core.createSharedSpace('Rules')
  const spaceId = space.id
  const d = createDispatcher(() => core)
  await core.memberAdd({ spaceId, person: editor, role: 'editor' })
  const before = space.base.local.length
  const duplicate = await d.handle('member.add', { spaceId, person: editor, role: 'viewer' })
  t.is(duplicate.error.code, 'ALREADY_MEMBER')
  const demote = await d.handle('member.update', { spaceId, person: core.personId, role: 'editor' })
  t.is(demote.error.code, 'OWNER_PROTECTED')
  t.is(space.base.local.length, before, 'refused calls write no event')
  const name = await d.handle('member.update', { spaceId, person: core.personId, displayName: 'Alice' })
  t.ok(name.ok, 'name-only RPC passes parameter validation')
  const racer = '44'.repeat(32)
  const results = await Promise.allSettled([
    core.memberAdd({ spaceId, person: racer, role: 'editor' }),
    core.memberAdd({ spaceId, person: racer, role: 'editor' })
  ])
  t.is(results.filter((r) => r.status === 'fulfilled').length, 1)
  t.is(results.find((r) => r.status === 'rejected').reason.code, 'ALREADY_MEMBER')
})
