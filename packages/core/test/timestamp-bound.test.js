const test = require('brittle')
const { createApply } = require('../lib/apply')
const { FUTURE_SKEW_MS } = require('../lib/constants')
const K = require('../lib/keys')
const { fakeView, fakeHost, node, newId } = require('./helpers')

const SP = 'dd'.repeat(32)
const A = 'a1'.repeat(32)
const B = 'a2'.repeat(32)
const B2 = 'a3'.repeat(32)
const C = 'a4'.repeat(32)
const PA = '11'.repeat(32)
const PB = '22'.repeat(32)
const PC = '33'.repeat(32)
const F = '44'.repeat(16)
const N = '55'.repeat(16)
const BASE = 1700000000000
const FUTURE = BASE + 365 * 24 * 60 * 60 * 1000

function ev2(type, fields, writer = A, ts = BASE) {
  return { v: 2, type, id: newId(), sp: SP, ts, writer, ...fields }
}

async function get(view, key) {
  const rec = await view.get(key)
  return rec ? rec.value : null
}

async function run(view, host, value) {
  await createApply()([node(value.writer, Object.freeze(value))], view, host)
  return value
}

function preamble() {
  return [
    ev2('space.init', { name: 'Team', kind: 'shared', person: PA, deviceLabel: 'Owner' }, A, 1),
    ev2('member.add', { person: PB, role: 'editor', displayName: 'Editor' }, A, 2),
    ev2('device.add', { person: PB, target: B, label: 'Editor PC' }, A, 3),
    ev2('device.add', { person: PB, target: B2, label: 'Editor phone' }, A, 4),
    ev2('member.add', { person: PC, role: 'editor', displayName: 'Other' }, A, 5),
    ev2('device.add', { person: PC, target: C, label: 'Other PC' }, A, 6),
    ev2('folder.create', { folderId: F, parentId: null, name: 'Folder', order: 'a0' }, A, 7),
    ev2('note.create', { noteId: N, folderId: F, name: 'Note', order: 'a0' }, A, 8)
  ]
}

async function setup({ events = preamble(), seed = true } = {}) {
  const view = fakeView()
  const host = fakeHost()
  for (const ev of events) await run(view, host, ev)
  if (seed) await run(view, host, ev2('device.label', { target: A, label: 'Anchor' }))
  return { view, host }
}

function snapshot(view) {
  return [...view._map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
}

test('4.1: a current rename can beat a far-future editor rename', async function (t) {
  const { view, host } = await setup()
  const attack = await run(view, host, ev2('note.meta', { noteId: N, name: 'Future' }, B, FUTURE))
  t.is((await get(view, K.note(N))).nameStamp.ts, BASE + FUTURE_SKEW_MS)
  // The other person's last event was five minutes ago.
  const current = BASE + FUTURE_SKEW_MS + 1
  await run(view, host, ev2('note.meta', { noteId: N, name: 'Current' }, A, current))
  t.is((await get(view, K.note(N))).name, 'Current')
  t.is((await get(view, K.note(N))).nameStamp.ts, current)
  t.is(attack.ts, FUTURE)
  t.absent(Object.hasOwn(attack, 'orderTs'), 'input event remains unchanged')
})

test('4.2: timestamps at and within the skew bound keep their raw stamp', async function (t) {
  const { view, host } = await setup()
  for (const ts of [BASE + 1, BASE + FUTURE_SKEW_MS]) {
    await run(view, host, ev2('note.meta', { noteId: N, name: 'Within' + ts }, B, ts))
    t.is((await get(view, K.note(N))).nameStamp.ts, ts)
    t.is((await get(view, K.person(PB))).lastOrderTs, ts)
  }
})

test('4.3: successive clamped edits advance by one millisecond', async function (t) {
  const { view, host } = await setup()
  await run(view, host, ev2('note.meta', { noteId: N, name: 'First' }, B, FUTURE))
  await run(view, host, ev2('note.meta', { noteId: N, name: 'Second' }, B, FUTURE + 1))
  const note = await get(view, K.note(N))
  t.is(note.name, 'Second')
  t.is(note.nameStamp.ts, BASE + FUTURE_SKEW_MS + 1)
  t.alike(await get(view, K.ORDER), {
    top: [
      { person: PB, t: BASE + FUTURE_SKEW_MS + 1 },
      { person: PA, t: BASE }
    ]
  })
})

test('4.4: two permutations including a far-future event have identical full snapshots', async function (t) {
  const events = preamble()
  events.push(ev2('device.label', { target: A, label: 'Anchor' }, A, BASE))
  events.push(ev2('device.label', { target: B, label: 'Anchor B' }, B, BASE - 2))
  events.push(ev2('device.label', { target: C, label: 'Anchor C' }, C, BASE - 1))
  // These within-skew edits do not advance the reference used by B.
  const edits = [
    ev2('note.meta', { noteId: N, name: 'Owner' }, A, BASE),
    ev2('note.meta', { noteId: N, name: 'Future' }, B, FUTURE),
    ev2('note.meta', { noteId: N, name: 'Other' }, C, BASE - 1)
  ]
  const snapshots = []
  for (const order of [
    [0, 1, 2],
    [2, 1, 0]
  ]) {
    const { view, host } = await setup({ events, seed: false })
    await createApply()(
      order.map((i) => node(edits[i].writer, edits[i])),
      view,
      host
    )
    t.is((await get(view, K.note(N))).name, 'Future')
    t.is((await get(view, K.note(N))).nameStamp.ts, BASE + FUTURE_SKEW_MS)
    snapshots.push(snapshot(view))
    await run(view, host, edits[1])
    t.alike(snapshot(view), snapshots[snapshots.length - 1], 'duplicate changes no state')
  }
  t.alike(snapshots[0], snapshots[1], 'all view keys, including ordering state, agree')
})

test('4.5: creation, update, deletion, history and device display times stay raw', async function (t) {
  const { view, host } = await setup()
  const noteId = '66'.repeat(16)
  await run(view, host, ev2('note.create', { noteId, folderId: F, name: 'Future', order: 'a1' }, B, FUTURE))
  let note = await get(view, K.note(noteId))
  t.is(note.createdAt, FUTURE)
  t.is(note.updatedAt, FUTURE)
  t.is(note.nameStamp.ts, BASE + FUTURE_SKEW_MS)
  const update = ev2('note.update', { noteId, update: 'AAAA' }, B, FUTURE + 1)
  let delivered = null
  await createApply({
    onRemoteNoteUpdate: (ev) => {
      delivered = ev
    }
  })([node(B, update)], view, host)
  t.is(delivered, update, 'callback receives the original event')
  await run(view, host, ev2('note.delete', { noteId }, B, FUTURE + 2))
  const version = await run(
    view,
    host,
    ev2('note.version', { noteId, label: 'Saved', text: 'AAAA', author: 'user' }, B, FUTURE + 3)
  )
  note = await get(view, K.note(noteId))
  t.is(note.updatedAt, FUTURE + 1)
  t.is(note.deletedAt, FUTURE + 2)
  t.is(note.deletedStamp.ts, BASE + FUTURE_SKEW_MS + 2)
  t.is((await get(view, K.device(B))).lastTs, FUTURE + 3)
  t.ok(await get(view, K.ver(noteId, (FUTURE + 3).toString(16).padStart(16, '0'), version.id)))
  t.absent(JSON.stringify(snapshot(view)).includes('"orderTs"'), 'derived event field never enters the view')
})

test('4.7: invalid events cannot move the ordering reference or writer clock', async function (t) {
  const { view, host } = await setup()
  const before = await get(view, K.ORDER)
  const people = await Promise.all([PA, PB, PC].map((p) => get(view, K.person(p))))
  const device = await get(view, K.device(B))
  const invalid = [
    [ev2('note.meta', { noteId: N, name: 'Bad', extra: true }, B, FUTURE), 'bad-keys'],
    [ev2('space.rename', { name: 'Bad' }, B, FUTURE + 1), 'not-admin'],
    [ev2('note.meta', { noteId: 'ff'.repeat(16), name: 'Missing' }, B, FUTURE + 2), 'unknown-note'],
    [ev2('note.meta', { noteId: N, name: 'Unknown writer' }, 'ee'.repeat(32), FUTURE + 3), 'not-a-member']
  ]
  for (const [ev, reason] of invalid) {
    await run(view, host, ev)
    t.is((await get(view, K.invalid(ev.id))).reason, reason)
    t.alike(await get(view, K.ORDER), before)
    t.alike(await Promise.all([PA, PB, PC].map((p) => get(view, K.person(p)))), people)
    t.alike(await get(view, K.device(B)), device)
  }
  await run(view, host, ev2('note.meta', { noteId: N, name: 'Valid' }, C, FUTURE))
  t.is((await get(view, K.note(N))).nameStamp.ts, BASE + FUTURE_SKEW_MS, 'next valid edit still uses the old reference')
})

test('4.8: alternating devices of one person cannot leapfrog the bound', async function (t) {
  const { view, host } = await setup()
  for (let i = 0; i < 6; i++) {
    const writer = i % 2 ? B2 : B
    await run(view, host, ev2('note.meta', { noteId: N, name: 'Edit' + i }, writer, FUTURE + i))
    t.is((await get(view, K.note(N))).nameStamp.ts, BASE + FUTURE_SKEW_MS + i)
    t.is((await get(view, K.person(PB))).lastOrderTs, BASE + FUTURE_SKEW_MS + i)
  }
  const order = await get(view, K.ORDER)
  t.is(order.top.length, 2)
  t.alike(
    order.top.map((entry) => entry.person),
    [PB, PA],
    'top entries represent different persons'
  )
})

test('no reference means no clamp', async function (t) {
  // Only the owner has written, so there is no other person to bound against.
  const events = preamble().filter(
    (ev) => ev.type === 'space.init' || ev.type.startsWith('folder.') || ev.type.startsWith('note.')
  )
  const { view, host } = await setup({ events, seed: false })
  t.alike(await get(view, K.ORDER), { top: [{ person: PA, t: 8 }] })
  await run(view, host, ev2('note.meta', { noteId: N, name: 'Alone' }, A, FUTURE))
  t.is((await get(view, K.note(N))).nameStamp.ts, FUTURE)
  await run(view, host, ev2('note.meta', { noteId: N, name: 'Still alone' }, A, FUTURE + 1))
  t.is((await get(view, K.note(N))).nameStamp.ts, FUTURE + 1)
  t.alike(await get(view, K.ORDER), { top: [{ person: PA, t: FUTURE + 1 }] })
})

test('tracking re-reads person updates and never lowers a person high-water mark', async function (t) {
  const { view, host } = await setup()
  await run(view, host, ev2('member.update', { person: PB, role: 'editor', displayName: 'Changed' }, B, FUTURE))
  t.is((await get(view, K.person(PB))).displayName, 'Changed')
  t.is((await get(view, K.person(PB))).lastOrderTs, BASE + FUTURE_SKEW_MS)
  await run(view, host, ev2('note.meta', { noteId: N, name: 'Older raw time' }, B, BASE - 1))
  t.is((await get(view, K.note(N))).nameStamp.ts, BASE - 1, 'formula still uses the lower raw time')
  t.is((await get(view, K.person(PB))).lastOrderTs, BASE + FUTURE_SKEW_MS)
  await run(view, host, ev2('member.remove', { person: PB }, B, FUTURE + 1))
  t.is((await get(view, K.person(PB))).status, 'removed', 'tracking preserves self-removal')
  const before = await get(view, K.ORDER)
  const rejected = await run(view, host, ev2('note.meta', { noteId: N, name: 'Removed' }, B, FUTURE + 2))
  t.is((await get(view, K.invalid(rejected.id))).reason, 'not-a-member')
  t.alike(await get(view, K.ORDER), before)
})

test('top two track the highest distinct persons and handle equal times deterministically', async function (t) {
  const { view, host } = await setup()
  await run(view, host, ev2('device.label', { target: B, label: 'B' }, B, BASE))
  await run(view, host, ev2('device.label', { target: C, label: 'C' }, C, BASE))
  t.alike(await get(view, K.ORDER), {
    top: [
      { person: PA, t: BASE },
      { person: PB, t: BASE }
    ]
  })
  await run(view, host, ev2('note.meta', { noteId: N, name: 'C future' }, C, FUTURE))
  t.alike(await get(view, K.ORDER), {
    top: [
      { person: PC, t: BASE + FUTURE_SKEW_MS },
      { person: PA, t: BASE }
    ]
  })
  await run(view, host, ev2('note.meta', { noteId: N, name: 'C again' }, C, FUTURE + 1))
  t.is((await get(view, K.person(PC))).lastOrderTs, BASE + FUTURE_SKEW_MS + 1, 'top person references the runner-up')
  await run(view, host, ev2('note.meta', { noteId: N, name: 'B future' }, B, FUTURE + 2))
  t.is(
    (await get(view, K.person(PB))).lastOrderTs,
    BASE + 2 * FUTURE_SKEW_MS + 1,
    'person outside the top two references the leader'
  )
})
