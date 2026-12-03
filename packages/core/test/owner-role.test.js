const test = require('brittle')
const tmp = require('test-tmp')
const SpacesCore = require('../lib/core')
const reader = require('../lib/reader')
const { createApply } = require('../lib/apply')
const K = require('../lib/keys')
const { fakeView, fakeHost, node, newId } = require('./helpers')

const SP = 'dd'.repeat(32)
// devices (writers) and their persons
const W_OWNER = 'a1'.repeat(32)
const W_ADMIN = 'a2'.repeat(32)
const W_ADMIN2 = 'a3'.repeat(32)
const W_EDITOR = 'a4'.repeat(32)
const W_VIEWER = 'a5'.repeat(32)
const P_OWNER = '11'.repeat(32)
const P_ADMIN = '12'.repeat(32)
const P_ADMIN2 = '13'.repeat(32)
const P_EDITOR = '14'.repeat(32)
const P_VIEWER = '15'.repeat(32)

let clock = 1

function ev2(type, fields, writer, v = 2) {
  return { v, type, id: newId(), sp: SP, ts: clock++, writer, ...fields }
}

async function run(view, host, value) {
  await createApply()([node(value.writer, value)], view, host)
  return value
}

async function get(view, key) {
  const n = await view.get(key)
  return n ? n.value : null
}

// returns the rejection reason recorded for an event, or null when it applied
async function reasonOf(view, value) {
  const rec = await get(view, K.invalid(value.id))
  return rec ? rec.reason : null
}

// A shared space: owner (admin), a second admin, an editor and a viewer, each with one device.
async function setup() {
  const view = fakeView()
  const host = fakeHost()
  await run(
    view,
    host,
    ev2('space.init', { name: 'Team', kind: 'shared', person: P_OWNER, deviceLabel: 'PC' }, W_OWNER)
  )
  const people = [
    [P_ADMIN, 'admin', W_ADMIN],
    [P_ADMIN2, 'admin', W_ADMIN2],
    [P_EDITOR, 'editor', W_EDITOR],
    [P_VIEWER, 'viewer', W_VIEWER]
  ]
  for (const [person, role, writer] of people) {
    await run(view, host, ev2('member.add', { person, role, displayName: '' }, W_OWNER))
    await run(view, host, ev2('device.add', { person, target: writer, label: '' }, W_OWNER))
  }
  return { view, host }
}

async function roleOf(view, person) {
  return (await get(view, K.person(person))).role
}

test('an unsupported schema halts apply (UPDATE_REQUIRED path)', async function (t) {
  // validateEvent flags v > SCHEMA_VERSION as unsupported and apply interrupts the host.
  const { view, host } = await setup()
  await run(view, host, ev2('space.rename', { name: 'Future' }, W_OWNER, 5))
  t.is(host.interrupted, 'UPDATE_REQUIRED')
  t.is((await get(view, K.META)).name, 'Team', 'later event not applied')
})

test('admin cannot demote the owner', async function (t) {
  const { view, host } = await setup()
  const e = await run(view, host, ev2('member.update', { person: P_OWNER, role: 'editor', displayName: '' }, W_ADMIN))
  t.is(await reasonOf(view, e), 'owner-protected')
  t.is(await roleOf(view, P_OWNER), 'admin')
})

test('owner may still change their own display name', async function (t) {
  const { view, host } = await setup()
  const e = await run(
    view,
    host,
    ev2('member.update', { person: P_OWNER, role: 'admin', displayName: 'Boss' }, W_OWNER)
  )
  t.is(await reasonOf(view, e), null)
  t.is((await get(view, K.person(P_OWNER))).displayName, 'Boss')
})

test('admin cannot remove the owner or the owner devices', async function (t) {
  const { view, host } = await setup()
  const rm = await run(view, host, ev2('member.remove', { person: P_OWNER }, W_ADMIN))
  t.is(await reasonOf(view, rm), 'owner-protected')
  t.is((await get(view, K.person(P_OWNER))).status, 'active')
  const dev = await run(view, host, ev2('device.remove', { target: W_OWNER }, W_ADMIN))
  t.is(await reasonOf(view, dev), 'owner-protected')
  t.is((await get(view, K.device(W_OWNER))).status, 'active')
})

test('only the owner manages other admins', async function (t) {
  const { view, host } = await setup()
  const demote = await run(
    view,
    host,
    ev2('member.update', { person: P_ADMIN2, role: 'editor', displayName: '' }, W_ADMIN)
  )
  t.is(await reasonOf(view, demote), 'owner-only')
  t.is(await roleOf(view, P_ADMIN2), 'admin')
  const remove = await run(view, host, ev2('member.remove', { person: P_ADMIN2 }, W_ADMIN))
  t.is(await reasonOf(view, remove), 'owner-only')
  t.is((await get(view, K.person(P_ADMIN2))).status, 'active')

  // the owner can do both
  const ok1 = await run(
    view,
    host,
    ev2('member.update', { person: P_ADMIN2, role: 'editor', displayName: '' }, W_OWNER)
  )
  t.is(await reasonOf(view, ok1), null)
  t.is(await roleOf(view, P_ADMIN2), 'editor')
  const ok2 = await run(view, host, ev2('member.remove', { person: P_ADMIN }, W_OWNER))
  t.is(await reasonOf(view, ok2), null)
  t.is((await get(view, K.person(P_ADMIN))).status, 'removed')
})

test('a non-owner admin may still leave', async function (t) {
  const { view, host } = await setup()
  const leave = await run(view, host, ev2('member.remove', { person: P_ADMIN }, W_ADMIN))
  t.is(await reasonOf(view, leave), null)
  t.is((await get(view, K.person(P_ADMIN))).status, 'removed')
})

test('admins still manage editors and viewers', async function (t) {
  const { view, host } = await setup()
  const e1 = await run(view, host, ev2('member.update', { person: P_EDITOR, role: 'viewer', displayName: '' }, W_ADMIN))
  t.is(await reasonOf(view, e1), null)
  t.is(await roleOf(view, P_EDITOR), 'viewer')
  const e2 = await run(view, host, ev2('member.remove', { person: P_VIEWER }, W_ADMIN))
  t.is(await reasonOf(view, e2), null)
  t.is((await get(view, K.person(P_VIEWER))).status, 'removed')
  const e3 = await run(view, host, ev2('member.update', { person: P_EDITOR, role: 'admin', displayName: '' }, W_ADMIN))
  t.is(await reasonOf(view, e3), null, 'admins can still promote')
  t.is(await roleOf(view, P_EDITOR), 'admin')
})

test('the owner cannot demote themself, even as the only admin', async function (t) {
  const { view, host } = await setup()
  // leave the owner as the only admin
  await run(view, host, ev2('member.remove', { person: P_ADMIN }, W_OWNER))
  await run(view, host, ev2('member.remove', { person: P_ADMIN2 }, W_OWNER))
  const e = await run(view, host, ev2('member.update', { person: P_OWNER, role: 'editor', displayName: '' }, W_OWNER))
  t.is(await reasonOf(view, e), 'owner-protected', 'owner cannot demote self (owner rule)')
  t.is(await roleOf(view, P_OWNER), 'admin')
})

test('the last admin cannot be demoted (owner gone, one admin left)', async function (t) {
  const { view, host } = await setup()
  await run(view, host, ev2('member.remove', { person: P_ADMIN2 }, W_OWNER))
  // owner leaves; P_ADMIN is now the only active admin
  await run(view, host, ev2('member.remove', { person: P_OWNER }, W_OWNER))
  t.is((await get(view, K.person(P_OWNER))).status, 'removed')
  const e = await run(view, host, ev2('member.update', { person: P_ADMIN, role: 'editor', displayName: '' }, W_ADMIN))
  t.is(await reasonOf(view, e), 'last-admin')
  t.is(await roleOf(view, P_ADMIN), 'admin')
})

test('an owner who has left does not block the remaining admins', async function (t) {
  const { view, host } = await setup()
  const leave = await run(view, host, ev2('member.remove', { person: P_OWNER }, W_OWNER))
  t.is(await reasonOf(view, leave), null, 'owner can leave')
  const demote = await run(
    view,
    host,
    ev2('member.update', { person: P_ADMIN2, role: 'editor', displayName: '' }, W_ADMIN)
  )
  t.is(await reasonOf(view, demote), null, 'owner-only is skipped when the owner is inactive')
  t.is(await roleOf(view, P_ADMIN2), 'editor')
})

test('a re-added owner (as editor) is no longer protected and does not block admins', async function (t) {
  const { view, host } = await setup()
  await run(view, host, ev2('member.remove', { person: P_OWNER }, W_OWNER))
  const readd = await run(view, host, ev2('member.add', { person: P_OWNER, role: 'editor', displayName: '' }, W_ADMIN))
  t.is(await reasonOf(view, readd), null, 'owner re-added as editor')
  t.is(await roleOf(view, P_OWNER), 'editor')

  const demote = await run(
    view,
    host,
    ev2('member.update', { person: P_ADMIN2, role: 'editor', displayName: '' }, W_ADMIN)
  )
  t.is(await reasonOf(view, demote), null, 'a non-owner admin can manage another admin')

  // removing the person removed their device; link a new one
  const W_OWNER2 = 'a6'.repeat(32)
  await run(view, host, ev2('device.add', { person: P_OWNER, target: W_OWNER2, label: '' }, W_ADMIN))
  const rename = await run(
    view,
    host,
    ev2('member.update', { person: P_OWNER, role: 'editor', displayName: 'Back' }, W_OWNER2)
  )
  t.is(await reasonOf(view, rename), null, 're-added owner can edit own display name')
  t.is((await get(view, K.person(P_OWNER))).displayName, 'Back')

  const remove = await run(view, host, ev2('member.remove', { person: P_OWNER }, W_ADMIN))
  t.is(await reasonOf(view, remove), null, 'an admin can remove the re-added owner')
  t.is((await get(view, K.person(P_OWNER))).status, 'removed')
})

test('core: members.list flags the owner, and reopening appends nothing invalid', async function (t) {
  t.timeout(60000)
  const dir = await tmp(t)
  const core = new SpacesCore({ storageDir: dir, bootstrap: [] })
  await core.open()
  let closed = false
  t.teardown(() => {
    if (!closed) return core.close()
  })

  const shared = await core.createSharedSpace('Team')
  const spaceId = shared.id

  const other = '22'.repeat(32)
  await core.memberAdd({ spaceId, person: other, role: 'admin', displayName: 'Ana' })
  const { persons } = await core.membersList({ spaceId })
  t.is(persons.filter((p) => p.owner).length, 1, 'exactly one owner')
  t.is(persons.find((p) => p.owner).personId, core.personId, 'the creator is the owner')
  t.absent(persons.find((p) => p.personId === other).owner, 'others carry no owner flag')

  const before = (await reader.getMeta(shared.view)).invalidCount
  closed = true
  await core.close()

  const again = new SpacesCore({ storageDir: dir, bootstrap: [] })
  await again.open()
  t.teardown(() => again.close())
  await new Promise((resolve) => setTimeout(resolve, 1500))
  const space = again.spaces.get(spaceId)
  const meta = await reader.getMeta(space.view)
  t.is(meta.invalidCount, before, 'reopen appends no invalid event')
})
