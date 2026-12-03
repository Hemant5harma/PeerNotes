const test = require('brittle')
const b4a = require('b4a')
const Y = require('yjs')
const Hypercore = require('hypercore')
const Hyperbee = require('hyperbee')
const SpacesCore = require('../lib/core')
const { deflateSync } = require('fflate/browser')
const { createApply } = require('../lib/apply')
const reader = require('../lib/reader')
const { inflateCapped } = require('../lib/inflate')
const C = require('../lib/constants')
const K = require('../lib/keys')
const { fakeHost, node, newId, tmp, testnet, waitFor } = require('./helpers')

const A = 'aa'.repeat(32)
const SP = 'bb'.repeat(32)
const PERSON = 'cc'.repeat(32)
const FOLDER = 'dd'.repeat(16)
const NOTE = 'ee'.repeat(16)

function record(bytes, compressed = false) {
  return { update: b4a.toString(b4a.from(compressed ? deflateSync(bytes) : bytes), 'base64'), z: compressed ? 1 : 0 }
}

async function fullMerge(view, noteId) {
  const updates = []
  for await (const { value } of view.createReadStream(K.prefixRange('yu/' + noteId + '/'))) {
    const bytes = b4a.from(value.update, 'base64')
    updates.push(value.z ? inflateCapped(bytes, C.MAX_NOTE_UPDATE_INFLATED) : bytes)
  }
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Y.mergeUpdates(updates))
  return { doc, count: updates.length }
}

async function fixture(t, applyModule = { createApply }) {
  const core = new Hypercore(await tmp(t))
  const view = new Hyperbee(core, { keyEncoding: 'utf-8', valueEncoding: 'json' })
  await view.ready()
  t.teardown(() => view.close())
  const host = fakeHost()
  let ts = 0
  function event(type, fields) {
    return { v: 2, type, id: newId(), sp: SP, ts: ++ts, writer: A, ...fields }
  }
  async function run(type, fields, compact = true) {
    await applyModule.createApply({ compact })([node(A, event(type, fields))], view, host)
  }
  await run('space.init', { name: 'P', kind: 'personal', person: PERSON, deviceLabel: '' })
  await run('folder.create', { folderId: FOLDER, parentId: null, name: 'F', order: 'a0' })
  await run('note.create', { noteId: NOTE, folderId: FOLDER, name: 'N', order: 'a0' })
  return { view, run }
}

function edit(doc, text) {
  let delta = null
  function onUpdate(update) {
    delta = update
  }
  doc.on('update', onUpdate)
  doc.getText('md').insert(doc.getText('md').length, text)
  doc.off('update', onUpdate)
  return delta
}

test('compacted state matches all yu records on three real writers after 201 interleaved updates', async function (t) {
  t.timeout(180000)
  const tn = await testnet(t)
  const cores = []
  for (let i = 0; i < 3; i++) {
    const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap, liveSync: false })
    await core.open()
    cores.push(core)
    t.teardown(() => core.close())
  }
  const { id: spaceId } = await cores[0].createSharedSpace('Compaction')
  for (const core of cores.slice(1)) {
    const invite = await cores[0].createInvite({ spaceId, role: 'editor' })
    await core.joinSpace({ invite: invite.invite })
    await waitFor(() => core.spaces.get(spaceId)?.writable)
  }
  const spaces = cores.map((core) => core.spaces.get(spaceId))
  await waitFor(async () => {
    const devices = await Promise.all(spaces.map((space) => reader.listDevices(space.view)))
    return devices.every((list) => list.filter((device) => device.status === 'active').length === 3)
  })
  const { folderId } = await cores[0].folderCreate({ spaceId, name: 'F', order: 'a0' })
  const { noteId } = await cores[0].noteCreate({ spaceId, folderId, name: 'N', order: 'a0' })
  await waitFor(async () =>
    (await Promise.all(spaces.map((space) => reader.getNote(space.view, noteId)))).every(Boolean)
  )
  const docs = cores.map((_, i) => {
    const doc = new Y.Doc()
    doc.clientID = i + 1
    t.teardown(() => doc.destroy())
    return doc
  })
  for (let round = 0; round < 67; round++) {
    const deltas = docs.map((doc, i) => edit(doc, `${i}:${round} \u{1f600} `))
    await Promise.all(
      spaces.map((space, i) => space.write('note.update', { noteId, ...record(deltas[i], round % 2 === 0) }))
    )
    for (const doc of docs) for (const delta of deltas) Y.applyUpdate(doc, delta)
  }
  await waitFor(
    async () =>
      (await Promise.all(spaces.map((space) => reader.getNote(space.view, noteId)))).every((note) => note.seq === 201),
    60000
  )
  for (const [i, space] of spaces.entries()) {
    const state = await space.view.get(K.ys(noteId))
    t.ok(state, 'device ' + i + ' has compacted state')
    const reference = await fullMerge(space.view, noteId)
    t.is(reference.count, 201, 'device ' + i + ' retains every update')
    // A compacted read must never enumerate history.
    const doc = await reader.loadNoteDoc(
      {
        get: space.view.get.bind(space.view),
        createReadStream() {
          throw new Error('compacted read scanned yu records')
        }
      },
      noteId
    )
    t.is(doc.getText('md').toString(), reference.doc.getText('md').toString(), 'device ' + i + ' matches full merge')
    t.is(doc.getText('md').toString(), docs[0].getText('md').toString(), 'device ' + i + ' contains every edit')
    t.alike(Y.encodeStateVector(doc), Y.encodeStateVector(reference.doc), 'device ' + i + ' retains all writer clocks')
    reference.doc.destroy()
    doc.destroy()
  }
})

test('first-touch compaction includes every legacy record and the new delta', async function (t) {
  const { view, run } = await fixture(t)
  const doc = new Y.Doc()
  t.teardown(() => doc.destroy())
  for (const text of ['one ', 'two ', 'three ']) {
    await run('note.update', { noteId: NOTE, ...record(edit(doc, text), true) }, false)
  }
  t.is(await view.get(K.ys(NOTE)), null, 'legacy apply leaves no snapshot')
  t.is(await reader.getNoteText(view, NOTE), 'one two three ', 'legacy reads still work')
  await run('note.update', { noteId: NOTE, ...record(edit(doc, 'four')) })
  t.ok(await view.get(K.ys(NOTE)), 'next update creates snapshot')
  const reference = await fullMerge(view, NOTE)
  t.is(reference.count, 4)
  t.is(await reader.getNoteText(view, NOTE), 'one two three four')
  t.is(await reader.getNoteText(view, NOTE), reference.doc.getText('md').toString())
  reference.doc.destroy()
})

// Load isolated copies with smaller limits to exercise the production cap paths
// without allocating hundreds of MiB or mutating other tests' constants.
function withCaps(filename, caps) {
  const fs = require('fs')
  const Module = require('module')
  const resolved = require.resolve(filename)
  const loaded = new Module(resolved, module)
  loaded.filename = resolved
  loaded.paths = module.paths
  const originalRequire = loaded.require.bind(loaded)
  loaded.require = function (id) {
    return id === './constants' ? { ...C, ...caps } : originalRequire(id)
  }
  loaded._compile(fs.readFileSync(resolved, 'utf8'), resolved)
  return loaded.exports
}

test('over-cap merged state drops the snapshot and preserves legacy NOTE_TOO_LARGE reads', async function (t) {
  const caps = { MAX_NOTE_TOTAL_INFLATED: 256, MAX_NOTE_UPDATE_INFLATED: 256 }
  const applyModule = withCaps('../lib/apply', caps)
  const cappedReader = withCaps('../lib/reader', caps)
  const { view, run } = await fixture(t, applyModule)
  const doc = new Y.Doc()
  t.teardown(() => doc.destroy())
  await run('note.update', { noteId: NOTE, ...record(edit(doc, 'a'.repeat(150)), true) })
  t.ok(await view.get(K.ys(NOTE)), 'small state is compacted')
  await run('note.update', { noteId: NOTE, ...record(edit(doc, 'b'.repeat(150)), true) })
  t.is(await view.get(K.ys(NOTE)), null, 'oversized merged state cannot leave a stale snapshot')
  t.is((await reader.getNote(view, NOTE)).seq, 2, 'event remains accepted')
  t.is((await reader.getMeta(view)).invalidCount, 0)
  t.is(await reader.getNoteText(view, NOTE), 'a'.repeat(150) + 'b'.repeat(150), 'legacy records retain both edits')
  await t.exception(cappedReader.loadNoteDoc(view, NOTE), { code: 'NOTE_TOO_LARGE' })
  await run('note.update', { noteId: NOTE, ...record(edit(doc, 'c')) })
  t.is(await view.get(K.ys(NOTE)), null, 'later updates keep the legacy fallback')
  t.is((await reader.getNote(view, NOTE)).seq, 3)
})

test('bad or over-inflated updates remain accepted and invalidate compacted state', async function (t) {
  const caps = { MAX_NOTE_TOTAL_INFLATED: 1024, MAX_NOTE_UPDATE_INFLATED: 256 }
  const { view, run } = await fixture(t, withCaps('../lib/apply', caps))
  const doc = new Y.Doc()
  t.teardown(() => doc.destroy())
  await run('note.update', { noteId: NOTE, ...record(edit(doc, 'safe')) })
  t.ok(await view.get(K.ys(NOTE)))
  await run('note.update', { noteId: NOTE, ...record(new Uint8Array(1024), true) })
  t.is(await view.get(K.ys(NOTE)), null)
  t.is((await reader.getNote(view, NOTE)).seq, 2)
  const cappedReader = withCaps('../lib/reader', caps)
  await t.exception(cappedReader.loadNoteDoc(view, NOTE), { code: 'NOTE_TOO_LARGE' })
  await run('note.update', { noteId: NOTE, ...record(new Uint8Array([255])) })
  t.is((await reader.getMeta(view)).invalidCount, 0, 'compaction never rejects legacy-accepted payloads')
  t.is(await view.get(K.ys(NOTE)), null)
  const other = 'ff'.repeat(16)
  await run('note.create', { noteId: other, folderId: FOLDER, name: 'Other', order: 'a1' })
  await run('note.update', { noteId: other, ...record(Y.encodeStateAsUpdate(doc)) })
  t.ok(await view.get(K.ys(other)))
  await run('note.update', { noteId: other, ...record(new Uint8Array([255])) })
  t.is(await view.get(K.ys(other)), null, 'malformed input also invalidates an existing snapshot')
  t.is((await reader.getNote(view, other)).seq, 2)
  t.is((await reader.getMeta(view)).invalidCount, 0)
})

test('compressed snapshots larger than one update use the total-note inflation cap', async function (t) {
  const caps = { MAX_NOTE_TOTAL_INFLATED: 1024, MAX_NOTE_UPDATE_INFLATED: 128 }
  const { view, run } = await fixture(t, withCaps('../lib/apply', caps))
  const doc = new Y.Doc()
  t.teardown(() => doc.destroy())
  for (let i = 0; i < 3; i++) await run('note.update', { noteId: NOTE, ...record(edit(doc, 'x'.repeat(80)), true) })
  const state = (await view.get(K.ys(NOTE))).value
  t.is(state.z, 1, 'deflate is used when it saves bytes')
  const inflated = inflateCapped(b4a.from(state.update, 'base64'), caps.MAX_NOTE_TOTAL_INFLATED)
  t.ok(inflated.length > caps.MAX_NOTE_UPDATE_INFLATED)
  const cappedReader = withCaps('../lib/reader', caps)
  t.is(await cappedReader.getNoteText(view, NOTE), 'x'.repeat(240))
})

test('reader caps both compressed and uncompressed snapshots by total size', async function (t) {
  const { view } = await fixture(t)
  const doc = new Y.Doc()
  doc.getText('md').insert(0, 'x'.repeat(300))
  const bytes = Y.encodeStateAsUpdate(doc)
  const cappedReader = withCaps('../lib/reader', { MAX_NOTE_TOTAL_INFLATED: 256 })
  for (const compressed of [false, true]) {
    await view.put(K.ys(NOTE), record(bytes, compressed))
    await t.exception(cappedReader.loadNoteDoc(view, NOTE), { code: 'NOTE_TOO_LARGE' })
  }
  doc.destroy()
})
