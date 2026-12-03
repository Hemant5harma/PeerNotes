const test = require('brittle')
const b4a = require('b4a')
const Y = require('yjs')
const { createApply, wouldCycle } = require('../lib/apply')
const K = require('../lib/keys')
const { fakeView: unbatchedView, fakeHost, node, newId } = require('./helpers')

function fakeView() {
  const view = unbatchedView()
  view.batch = function () {
    const pending = unbatchedView()
    for (const [key, value] of view._map) pending._map.set(key, structuredClone(value))
    pending.flush = async function () {
      view._map.clear()
      for (const [key, value] of pending._map) view._map.set(key, structuredClone(value))
    }
    return pending
  }
  return view
}

const A = 'aa'.repeat(32)
const B = 'bb'.repeat(32)
const C = 'cc'.repeat(32)
const SP = 'dd'.repeat(32)
const P_A = '11'.repeat(32) // person id for A
const P_B = '22'.repeat(32)
const P_C = '33'.repeat(32)

function ev2(type, fields, over = {}) {
  return {
    v: 2,
    type,
    id: newId(),
    sp: over.sp || SP,
    ts: over.ts != null ? over.ts : Date.now(),
    writer: over.writer || A,
    ...fields,
    ...over
  }
}

async function run(view, host, writer, value) {
  const apply = createApply()
  await apply([node(writer, value)], view, host)
}

async function get(view, key) {
  const n = await view.get(key)
  return n ? n.value : null
}

async function init(view, host, writer = A, ts = 1) {
  await run(
    view,
    host,
    writer,
    ev2('space.init', { name: 'Personal', kind: 'personal', person: P_A, deviceLabel: 'PC' }, { writer, ts })
  )
}

test('space.init creates meta + owner person + device', async function (t) {
  const view = fakeView()
  const host = fakeHost()
  await init(view, host)
  const meta = await get(view, K.META)
  t.is(meta.name, 'Personal')
  t.is(meta.kind, 'personal')
  t.is(meta.person, P_A)
  const p = await get(view, K.person(P_A))
  t.is(p.role, 'admin')
  t.is(p.status, 'active')
  const d = await get(view, K.device(A))
  t.is(d.person, P_A)
  t.is(d.indexer, true)
  t.is(d.label, 'PC')
})

test('member.add / update / remove with last-admin rule', async function (t) {
  const view = fakeView()
  const host = fakeHost()
  await init(view, host)
  await run(view, host, A, ev2('member.add', { person: P_B, role: 'editor', displayName: 'Ana' }, { ts: 2 }))
  t.is((await get(view, K.person(P_B))).role, 'editor')
  // update role
  await run(view, host, A, ev2('member.update', { person: P_B, role: 'admin', displayName: 'Ana B' }, { ts: 3 }))
  t.is((await get(view, K.person(P_B))).role, 'admin')
  // remove last admin (self) fails
  const before = (await get(view, K.META)).invalidCount
  await run(view, host, A, ev2('member.remove', { person: P_A }, { ts: 4 }))
  t.ok((await get(view, K.META)).invalidCount > before)
})

test('membership invalidation fires only for accepted access reductions', async function (t) {
  const view = fakeView()
  const host = fakeHost()
  await init(view, host)
  let changes = 0
  const apply = createApply({
    onMembershipChange: () => {
      changes++
    }
  })
  let ts = 2
  async function event(type, fields, expected, writer = A) {
    await apply([node(writer, ev2(type, fields, { ts: ts++, writer }))], view, host)
    t.is(changes, expected, type + ' ' + (fields.role || ''))
  }
  await event('member.add', { person: P_B, role: 'editor', displayName: 'B' }, 0)
  await event('device.add', { person: P_B, target: B, label: 'B' }, 0)
  await event('member.update', { person: P_B, role: 'admin', displayName: 'B' }, 0)
  await event('member.update', { person: P_B, role: 'editor', displayName: 'Bee' }, 0)
  await event('member.update', { person: P_B, role: 'viewer', displayName: 'Bee' }, 1)
  await event('member.update', { person: P_B, role: 'viewer', displayName: 'New name' }, 1)
  await event('member.update', { person: P_B, role: 'editor', displayName: 'Bee' }, 1)
  await event('member.update', { person: P_B, role: 'admin', displayName: 'Bee' }, 1)
  await event('member.update', { person: P_B, role: 'viewer', displayName: 'Bee' }, 2)
  await event('member.update', { person: P_A, role: 'viewer', displayName: '' }, 2, B)
  await event('device.remove', { target: B }, 3)
  await event('device.remove', { target: B }, 3)
  await event('member.remove', { person: P_B }, 4)
  await event('member.remove', { person: P_B }, 4)
})

test('membership invalidation compares earlier person changes within one batch', async function (t) {
  const view = fakeView()
  const host = fakeHost()
  await init(view, host)
  let changes = 0
  const apply = createApply({
    onMembershipChange: () => {
      changes++
    }
  })
  const events = [
    ev2('member.add', { person: P_B, role: 'viewer', displayName: '' }, { ts: 2 }),
    ev2('member.update', { person: P_B, role: 'editor', displayName: '' }, { ts: 3 }),
    ev2('member.update', { person: P_B, role: 'viewer', displayName: '' }, { ts: 4 })
  ]
  await apply(
    events.map((ev) => node(A, ev)),
    view,
    host
  )
  t.is(changes, 1, 'demotion sees the pending promotion and notifies once after flush')
})

test('device.add caps indexers at 5; viewer is non-indexer', async function (t) {
  const view = fakeView()
  const host = fakeHost()
  await init(view, host)
  // add 8 people as editors, then their devices
  const writers = ['30', '31', '32', '33', '34', '35', '36', '37'].map((x) => x.repeat(32))
  const persons = ['40', '41', '42', '43', '44', '45', '46', '47'].map((x) => x.repeat(32))
  let ts = 2
  for (let i = 0; i < 8; i++) {
    await run(view, host, A, ev2('member.add', { person: persons[i], role: 'editor', displayName: '' }, { ts: ts++ }))
    await run(view, host, A, ev2('device.add', { person: persons[i], target: writers[i], label: '' }, { ts: ts++ }))
  }
  // A's device is indexer #1; first 4 added devices are indexers; rest not.
  let indexers = 0
  for (const [k, v] of view._map) {
    if (k.startsWith('device/') && v.indexer) indexers++
  }
  t.is(indexers, 5, 'exactly 5 indexers')

  // a viewer's device is never an indexer
  const viewerWriter = '99'.repeat(32)
  const viewerPerson = '88'.repeat(32)
  await run(view, host, A, ev2('member.add', { person: viewerPerson, role: 'viewer', displayName: '' }, { ts: ts++ }))
  await run(view, host, A, ev2('device.add', { person: viewerPerson, target: viewerWriter, label: '' }, { ts: ts++ }))
  t.is((await get(view, K.device(viewerWriter))).indexer, false, 'viewer device is non-indexer')
})

test('folder create/update; cycle rejection', async function (t) {
  const view = fakeView()
  const host = fakeHost()
  await init(view, host)
  const f1 = 'aa'.repeat(16)
  const f2 = 'bb'.repeat(16)
  await run(view, host, A, ev2('folder.create', { folderId: f1, parentId: null, name: 'Root', order: 'a0' }, { ts: 2 }))
  await run(view, host, A, ev2('folder.create', { folderId: f2, parentId: f1, name: 'Child', order: 'a1' }, { ts: 3 }))
  t.is((await get(view, K.folder(f2))).parentId, f1)
  // move f1 under f2 → cycle
  const before = (await get(view, K.META)).invalidCount
  await run(view, host, A, ev2('folder.update', { folderId: f1, parentId: f2 }, { ts: 4 }))
  t.ok((await get(view, K.META)).invalidCount > before, 'cycle move rejected')
  t.is((await get(view, K.folder(f1))).parentId, null, 'f1 unchanged')
  // rename f1 (valid)
  await run(view, host, A, ev2('folder.update', { folderId: f1, name: 'Root2' }, { ts: 5 }))
  t.is((await get(view, K.folder(f1))).name, 'Root2')
})

test('note create/update (yu storage) / meta / delete / version', async function (t) {
  const view = fakeView()
  const host = fakeHost()
  await init(view, host)
  const folderId = 'aa'.repeat(16)
  const noteId = 'bb'.repeat(16)
  await run(view, host, A, ev2('folder.create', { folderId, parentId: null, name: 'F', order: 'a0' }, { ts: 2 }))
  await run(view, host, A, ev2('note.create', { noteId, folderId, name: 'N', order: 'a0' }, { ts: 3 }))
  const up = b4a.toString(b4a.from([1, 2, 3]), 'base64')
  await run(view, host, A, ev2('note.update', { noteId, update: up }, { ts: 4 }))
  const n = await get(view, K.note(noteId))
  t.is(n.seq, 1)
  t.is(n.updatedAt, 4)
  // yu stored keyed by event id
  const yuKeys = [...view._map.keys()].filter((k) => k.startsWith('yu/' + noteId + '/'))
  t.is(yuKeys.length, 1)
  await run(view, host, A, ev2('note.meta', { noteId, pinned: true }, { ts: 5 }))
  t.ok((await get(view, K.note(noteId))).pinned)
  await run(view, host, A, ev2('note.delete', { noteId }, { ts: 6 }))
  t.ok((await get(view, K.note(noteId))).deleted)
  await run(
    view,
    host,
    A,
    ev2(
      'note.version',
      { noteId, label: null, text: b4a.toString(b4a.from('v1'), 'base64'), author: 'user' },
      { ts: 7 }
    )
  )
  const verKeys = [...view._map.keys()].filter((k) => k.startsWith('ver/' + noteId + '/'))
  t.is(verKeys.length, 1)
})

test('viewer content edits rejected; metadata admin checks', async function (t) {
  const view = fakeView()
  const host = fakeHost()
  await init(view, host)
  const viewerPerson = '88'.repeat(32)
  const viewerWriter = '99'.repeat(32)
  await run(view, host, A, ev2('member.add', { person: viewerPerson, role: 'viewer', displayName: '' }, { ts: 2 }))
  await run(view, host, A, ev2('device.add', { person: viewerPerson, target: viewerWriter, label: '' }, { ts: 3 }))
  // viewer tries to create a note
  const before = (await get(view, K.META)).invalidCount
  await run(
    view,
    host,
    viewerWriter,
    ev2('note.create', { noteId: 'cc'.repeat(16), folderId: 'dd'.repeat(16), name: 'x', order: 'a0' }, { ts: 4 })
  )
  t.ok((await get(view, K.META)).invalidCount > before, 'viewer note.create rejected')
})

test('personal-only types rejected in a shared space', async function (t) {
  const view = fakeView()
  const host = fakeHost()
  await run(
    view,
    host,
    A,
    ev2('space.init', { name: 'Shared', kind: 'shared', person: P_A, deviceLabel: 'PC' }, { ts: 1 })
  )
  const before = (await get(view, K.META)).invalidCount
  await run(view, host, A, ev2('settings.put', { key: 'x', value: 1 }, { ts: 2 }))
  t.ok((await get(view, K.META)).invalidCount > before, 'settings.put rejected in shared space')
})

test('duplicate event id ignored', async function (t) {
  const view = fakeView()
  const host = fakeHost()
  await init(view, host)
  const id = newId()
  const e = ev2('space.rename', { name: 'X' }, { ts: 2, id })
  await run(view, host, A, e)
  const dig1 = await get(view, K.DIGEST)
  await run(view, host, A, { ...e, name: 'Y' })
  const dig2 = await get(view, K.DIGEST)
  t.is(dig2.count, dig1.count)
})

test('convergence: 3 writers × folder/note ops, 12 interleavings', async function (t) {
  function mulberry32(a) {
    return function () {
      let v = (a += 0x6d2b79f5)
      v = Math.imul(v ^ (v >>> 15), v | 1)
      v ^= v + Math.imul(v ^ (v >>> 7), v | 61)
      return ((v ^ (v >>> 14)) >>> 0) / 4294967296
    }
  }
  const rand = mulberry32(0xbeef)
  const writers = [A, B, C]
  const persons = { [A]: P_A, [B]: P_B, [C]: P_C }

  // causal preamble applied identically before every interleaving
  const preamble = [
    ev2('space.init', { name: 'S', kind: 'personal', person: P_A, deviceLabel: '' }, { writer: A, ts: 1 }),
    ev2('member.add', { person: P_B, role: 'editor', displayName: '' }, { writer: A, ts: 2 }),
    ev2('member.add', { person: P_C, role: 'editor', displayName: '' }, { writer: A, ts: 3 }),
    ev2('device.add', { person: P_B, target: B, label: '' }, { writer: A, ts: 4 }),
    ev2('device.add', { person: P_C, target: C, label: '' }, { writer: A, ts: 5 })
  ]
  const folders = ['f0', 'f1', 'f2'].map((x) => x.repeat(16))
  const notes = ['n0', 'n1', 'n2', 'n3'].map((x) => x.repeat(16))
  const precreate = []
  let ts = 10
  for (const f of folders) {
    precreate.push(
      ev2(
        'folder.create',
        { folderId: f, parentId: null, name: f.slice(0, 4), order: 'a' + ts },
        { writer: A, ts: ts++ }
      )
    )
  }
  for (const n of notes) {
    precreate.push(
      ev2(
        'note.create',
        { noteId: n, folderId: folders[0], name: n.slice(0, 4), order: 'a' + ts },
        { writer: A, ts: ts++ }
      )
    )
  }

  const seqs = { [A]: [], [B]: [], [C]: [] }
  for (let i = 0; i < 30; i++) {
    for (const w of writers) {
      const kind = Math.floor(rand() * 3)
      let e
      if (kind === 0) {
        const f = folders[Math.floor(rand() * folders.length)]
        e = ev2('folder.update', { folderId: f, name: 'r' + i + w.slice(0, 2) }, { writer: w, ts: ts++ })
      } else if (kind === 1) {
        const n = notes[Math.floor(rand() * notes.length)]
        e = ev2('note.meta', { noteId: n, pinned: rand() > 0.5 }, { writer: w, ts: ts++ })
      } else {
        const n = notes[Math.floor(rand() * notes.length)]
        e = ev2(
          'note.update',
          { noteId: n, update: b4a.toString(b4a.from('u' + i + w.slice(0, 2)), 'base64') },
          { writer: w, ts: ts++ }
        )
      }
      seqs[w].push(e)
    }
  }

  function snapshot(view) {
    const out = {}
    for (const k of [...view._map.keys()].sort()) {
      if (k.startsWith('folder/') || k.startsWith('note/') || k === 'digest' || k === 'meta') out[k] = view._map.get(k)
    }
    return JSON.stringify(out)
  }

  async function applyInterleaving(order) {
    const view = fakeView()
    const host = fakeHost()
    const apply = createApply()
    for (const e of preamble) await apply([node(e.writer, e)], view, host)
    for (const e of precreate) await apply([node(e.writer, e)], view, host)
    const idx = { [A]: 0, [B]: 0, [C]: 0 }
    for (const w of order) {
      const e = seqs[w][idx[w]++]
      if (e) await apply([node(w, e)], view, host)
    }
    return snapshot(view)
  }

  function buildOrder() {
    const left = { [A]: seqs[A].length, [B]: seqs[B].length, [C]: seqs[C].length }
    const order = []
    while (left[A] + left[B] + left[C] > 0) {
      const avail = writers.filter((w) => left[w] > 0)
      const w = avail[Math.floor(rand() * avail.length)]
      order.push(w)
      left[w]--
    }
    return order
  }

  const snaps = []
  for (let i = 0; i < 12; i++) snaps.push(await applyInterleaving(buildOrder()))
  for (let i = 1; i < snaps.length; i++) {
    t.is(snaps[i], snaps[0], 'interleaving ' + i + ' matches 0')
  }
})

test('wouldCycle walks parent chain', async function (t) {
  const view = fakeView()
  const host = fakeHost()
  await init(view, host)
  const a = 'aa'.repeat(16)
  const b = 'bb'.repeat(16)
  const c = 'cc'.repeat(16)
  await run(view, host, A, ev2('folder.create', { folderId: a, parentId: null, name: 'a', order: 'a0' }, { ts: 2 }))
  await run(view, host, A, ev2('folder.create', { folderId: b, parentId: a, name: 'b', order: 'a1' }, { ts: 3 }))
  await run(view, host, A, ev2('folder.create', { folderId: c, parentId: b, name: 'c', order: 'a2' }, { ts: 4 }))
  t.ok(await wouldCycle(view, a, c), 'a under c cycles')
  t.absent(await wouldCycle(view, a, null), 'null parent never cycles')
})
test('member.add reactivates a removed person; active stays already-known; removed device stays removed', async function (t) {
  const view = fakeView()
  const host = fakeHost()
  await init(view, host)
  const W_B = '55'.repeat(32)
  let ts = 2
  await run(view, host, A, ev2('member.add', { person: P_B, role: 'editor', displayName: 'Ana' }, { ts: ts++ }))
  await run(view, host, A, ev2('device.add', { person: P_B, target: W_B, label: '' }, { ts: ts++ }))
  await run(view, host, A, ev2('member.remove', { person: P_B }, { ts: ts++ }))
  t.is((await get(view, K.person(P_B))).status, 'removed')
  t.is((await get(view, K.device(W_B))).status, 'removed')

  // re-adding an active person is ignored and keeps the role
  await run(view, host, A, ev2('member.add', { person: P_C, role: 'editor', displayName: 'Cy' }, { ts: ts++ }))
  await run(view, host, A, ev2('member.add', { person: P_C, role: 'viewer', displayName: 'Other' }, { ts: ts++ }))
  const c = await get(view, K.person(P_C))
  t.is(c.role, 'editor', 'active person role unchanged')
  t.is(c.displayName, 'Cy')

  // re-adding the removed person reactivates it with the event's fields
  const addTs = ts++
  await run(view, host, A, ev2('member.add', { person: P_B, role: 'viewer', displayName: 'Ana 2' }, { ts: addTs }))
  const b = await get(view, K.person(P_B))
  t.is(b.status, 'active')
  t.is(b.role, 'viewer')
  t.is(b.displayName, 'Ana 2')
  t.is(b.addedAt, addTs)
  t.is(b.removedAt, null)

  // the removed device key cannot be re-added
  const before = (await get(view, K.META)).invalidCount
  await run(view, host, A, ev2('device.add', { person: P_B, target: W_B, label: '' }, { ts: ts++ }))
  t.is((await get(view, K.device(W_B))).status, 'removed', 'old device key stays removed')
  t.ok((await get(view, K.META)).invalidCount > before, 'device.add for it is rejected')

  // a fresh device for the reactivated person is accepted
  const W_B2 = '56'.repeat(32)
  await run(view, host, A, ev2('device.add', { person: P_B, target: W_B2, label: '' }, { ts: ts++ }))
  t.is((await get(view, K.device(W_B2))).status, 'active')
})

test('name-only update preserves a promotion and refuses names for another person', async function (t) {
  const view = fakeView()
  const host = fakeHost()
  await init(view, host)
  await run(view, host, A, ev2('member.add', { person: P_B, role: 'editor', displayName: '' }))
  await run(view, host, A, ev2('device.add', { person: P_B, target: B, label: '' }))
  await run(view, host, A, ev2('member.update', { person: P_B, role: 'admin', displayName: '' }))
  await run(view, host, B, ev2('member.update', { person: P_B, displayName: 'Synced name' }, { writer: B }))
  t.is((await get(view, K.person(P_B))).role, 'admin', 'promotion survives stale name event')
  t.is((await get(view, K.person(P_B))).displayName, 'Synced name')
  const otherName = ev2('member.update', { person: P_B, displayName: 'Other' })
  await run(view, host, A, otherName)
  t.is((await get(view, K.invalid(otherName.id))).reason, 'not-admin')
})

test('device cap counts active devices per person, including self-added editor devices', async function (t) {
  const view = fakeView()
  const host = fakeHost()
  await init(view, host)
  await run(view, host, A, ev2('member.add', { person: P_B, role: 'editor', displayName: '' }))
  await run(view, host, A, ev2('device.add', { person: P_B, target: B, label: '' }))
  for (let i = 1; i < 10; i++) {
    await run(
      view,
      host,
      B,
      ev2('device.add', { person: P_B, target: i.toString(16).padStart(64, '0'), label: '' }, { writer: B })
    )
  }
  const extra = ev2('device.add', { person: P_B, target: C, label: '' }, { writer: B })
  await run(view, host, B, extra)
  t.is((await get(view, K.invalid(extra.id))).reason, 'device-cap')
  t.is(await get(view, K.device(C)), null, '11th device not written')
  t.is(host.added.length, 10, '11th device never reaches Autobase')
  await run(view, host, A, ev2('device.remove', { target: '1'.padStart(64, '0') }))
  await run(view, host, B, ev2('device.add', { person: P_B, target: C, label: '' }, { writer: B }))
  t.is((await get(view, K.device(C))).status, 'active', 'removed devices free a slot')
})

test('demotion to viewer removes indexer status from every active device', async function (t) {
  const view = fakeView()
  const host = fakeHost()
  await init(view, host)
  await run(view, host, A, ev2('member.add', { person: P_B, role: 'editor', displayName: '' }))
  for (const target of [B, C]) await run(view, host, A, ev2('device.add', { person: P_B, target, label: '' }))
  await run(view, host, A, ev2('member.update', { person: P_B, role: 'viewer', displayName: '' }))
  for (const target of [B, C]) {
    t.is((await get(view, K.device(target))).indexer, false)
    t.alike(
      host.added.findLast((entry) => entry.key === target).opts,
      { indexer: false },
      'host receives actual demotion'
    )
  }
})

test('demotion hands indexer slots to an admin device and never leaves zero indexers', async function (t) {
  const view = fakeView()
  const host = fakeHost()
  await init(view, host)
  await run(view, host, A, ev2('member.add', { person: P_B, role: 'editor', displayName: '' }))
  const bDevices = ['1', '2', '3', '4'].map((d) => d.padStart(64, '0'))
  for (const target of bDevices) await run(view, host, A, ev2('device.add', { person: P_B, target, label: '' }))
  const spare = '5'.padStart(64, '0') // A's second device: indexer cap is full, so it starts as non-indexer
  await run(view, host, A, ev2('device.add', { person: P_A, target: spare, label: '' }))
  t.is((await get(view, K.device(spare))).indexer, false, 'spare admin device starts as non-indexer')
  await run(view, host, A, ev2('member.update', { person: P_B, role: 'viewer', displayName: '' }))
  t.is((await get(view, K.device(spare))).indexer, true, 'admin device promoted to indexer')
  let indexers = 0
  for (const [k, v] of view._map) if (k.startsWith('device/') && v.indexer) indexers++
  t.ok(indexers >= 1, 'space keeps at least one indexer')
  for (const target of bDevices)
    t.is((await get(view, K.device(target))).indexer, false, 'demoted device is non-indexer')
})

test('deleted ancestors reject creates, folder parent changes and note moves', async function (t) {
  const view = fakeView()
  const host = fakeHost()
  await init(view, host)
  const root = newId()
  const child = newId()
  const other = newId()
  const noteId = newId()
  let ts = 2
  for (const [folderId, parentId] of [
    [root, null],
    [child, root],
    [other, null]
  ]) {
    await run(view, host, A, ev2('folder.create', { folderId, parentId, name: folderId, order: 'a0' }, { ts: ts++ }))
  }
  await run(view, host, A, ev2('note.create', { noteId, folderId: other, name: 'Note', order: 'a0' }, { ts: ts++ }))
  await run(view, host, A, ev2('folder.delete', { folderId: root }, { ts: ts++ }))
  for (const parentId of [root, child]) {
    for (const [type, fields] of [
      ['folder.create', { folderId: newId(), parentId, name: 'No', order: 'a0' }],
      ['folder.update', { folderId: other, parentId }],
      ['note.meta', { noteId, folderId: parentId }]
    ]) {
      const event = ev2(type, fields, { ts: ts++ })
      await run(view, host, A, event)
      t.is((await get(view, K.invalid(event.id))).reason, 'unknown-parent')
    }
  }
  t.is((await get(view, K.folder(other))).parentId, null)
  t.is((await get(view, K.note(noteId))).folderId, other)
  t.is((await get(view, K.folder(child))).deleted, false, 'no descendant tombstone')
  await run(view, host, A, ev2('folder.restore', { folderId: root }, { ts: ts++ }))
  await run(view, host, A, ev2('note.meta', { noteId, folderId: child }, { ts: ts++ }))
  t.is((await get(view, K.note(noteId))).folderId, child)
})

test('one real Hyperbee batch matches individual view writes for a fixed event sequence', async function (t) {
  const Hypercore = require('hypercore')
  const Hyperbee = require('hyperbee')
  const tmp = require('test-tmp')
  const core = new Hypercore(await tmp(t))
  const view = new Hyperbee(core, { keyEncoding: 'utf-8', valueEncoding: 'json' })
  await view.ready()
  t.teardown(() => view.close())
  const folderId = '44'.repeat(16)
  const noteId = '55'.repeat(16)
  const extra = ['60', '61', '62', '63'].map((s) => s.repeat(32))
  const doc = new Y.Doc()
  doc.clientID = 7
  doc.getText('md').insert(0, 'hello')
  const update = b4a.toString(Y.encodeStateAsUpdate(doc), 'base64')
  let sequence = 0
  function event(type, fields, over = {}) {
    sequence++
    return ev2(type, fields, { ts: sequence, id: sequence.toString(16).padStart(32, '0'), ...over })
  }
  const events = [
    event('space.init', { name: 'Shared', kind: 'shared', person: P_A, deviceLabel: 'PC' }),
    event('member.add', { person: P_B, role: 'editor', displayName: 'B' }),
    event('member.add', { person: P_C, role: 'admin', displayName: 'C' }),
    event('device.add', { person: P_B, target: B, label: 'B' }),
    event('device.add', { person: P_C, target: C, label: 'C' }),
    ...extra.slice(0, 3).map((target) => event('device.add', { person: P_A, target, label: 'extra' })),
    event('device.add', { person: P_B, target: extra[3], label: 'B2' }),
    event('member.update', { person: P_B, role: 'editor', displayName: 'Bee' }),
    event('space.rename', { name: 'Rejected' }, { writer: B }),
    event('folder.create', { folderId, parentId: null, name: 'F', order: 'a0' }),
    event('note.create', { noteId, folderId, name: 'N', order: 'a0' }),
    event('note.update', { noteId, update }),
    event('note.meta', { noteId, name: 'Renamed', pinned: true }),
    event('member.remove', { person: P_B }),
    event('device.remove', { target: C })
  ]
  events.push(events[14], events[15]) // duplicate ids must see earlier pending writes
  const nodes = events.map((e) => node(e.writer, e))
  const reference = unbatchedView()
  // Individual puts/dels persist immediately, as in the pre-batching apply path.
  reference.batch = () => ({
    get: reference.get,
    put: reference.put,
    del: reference.del,
    createReadStream: reference.createReadStream,
    async flush() {}
  })
  const referenceHost = fakeHost()
  const host = fakeHost()
  const apply = createApply({ compact: false })
  await apply(nodes, reference, referenceHost)
  let batches = 0
  let flushes = 0
  await apply(
    nodes,
    {
      batch() {
        batches++
        const b = view.batch()
        const flush = b.flush.bind(b)
        b.flush = async function () {
          flushes++
          await flush()
        }
        return b
      }
    },
    host
  )
  const actual = []
  for await (const { key, value } of view.createReadStream()) actual.push([key, value])
  const expected = [...reference._map].sort(([a], [b]) => a.localeCompare(b))
  t.alike(actual, expected, 'every key and value matches individual writes')
  t.is(batches, 1)
  t.is(flushes, 1)
  t.alike(host.added, referenceHost.added, 'writer admissions and promotion match')
  t.alike(host.removed, referenceHost.removed, 'writer removals match')
  t.is((await get(view, K.device(extra[2]))).indexer, true, 'pending non-indexer was promoted')
  t.is((await get(view, K.device(extra[3]))).status, 'removed', 'member scan saw pending devices')
  t.is((await get(view, K.META)).invalidCount, 1, 'rejection counted once')
  t.is((await get(view, K.note(noteId))).seq, 1, 'duplicate update ignored')
  doc.destroy()
})

test('unsupported schema flushes earlier events once and stops the batch', async function (t) {
  const view = fakeView()
  const host = fakeHost()
  const batch = view.batch
  let flushes = 0
  view.batch = function () {
    const b = batch()
    const flush = b.flush
    b.flush = async function () {
      flushes++
      await flush()
    }
    return b
  }
  const first = ev2('space.init', { name: 'P', kind: 'personal', person: P_A, deviceLabel: '' }, { ts: 1 })
  const future = ev2('space.rename', { name: 'Future' }, { v: 999, ts: 2 })
  const last = ev2('space.rename', { name: 'Unreachable' }, { ts: 3 })
  host.interrupt = function (reason) {
    this.interrupted = reason
    t.is(view._map.get(K.META).name, 'P', 'earlier writes persisted before interrupt')
  }
  await createApply()([node(A, first), node(A, future), node(A, last)], view, host)
  t.is(flushes, 1)
  t.is(host.interrupted, 'UPDATE_REQUIRED')
  t.is((await get(view, K.DIGEST)).count, 1)
  t.is(await get(view, K.ev(future.id)), null)
  t.is(await get(view, K.ev(last.id)), null)
})
