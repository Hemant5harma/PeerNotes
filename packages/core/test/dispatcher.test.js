const test = require('brittle')
const tmp = require('test-tmp')
const b4a = require('b4a')
const Y = require('yjs')
const SpacesCore = require('../lib/core')
const createDispatcher = require('../lib/dispatcher')
const { testnet, waitFor } = require('./helpers')
const fs = require('fs')
const path = require('path')
const crypto = require('hypercore-crypto')
const { signManifest, sha256File } = require('../lib/updates')

test('personal themes are scoped to the account and use bounded colour records', async function (t) {
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  await core.ensurePersonalSpace({ seed: false })
  const d = createDispatcher(() => core)
  const theme = { name: 'Bay', colours: 'abcdef'.repeat(8), font: 'serif' }
  const saved = await d.handle('themes.save', { ...theme, spaceId: 'b'.repeat(64) })
  t.ok(saved.ok)
  const { themeId } = saved.result
  t.alike((await d.handle('themes.list')).result, [{ ...theme, themeId }])
  t.ok((await d.handle('themes.save', { ...theme, themeId, name: 'Cove' })).ok)
  t.is((await d.handle('themes.list')).result[0].name, 'Cove')
  for (const patch of [{ colours: 'url(x)' }, { name: '  ' }, { font: 'other' }, { themeId: 'oops' }]) {
    t.is((await d.handle('themes.save', { ...theme, ...patch })).error.code, 'INVALID_INPUT')
  }
  t.ok((await d.handle('themes.remove', { themeId })).ok)
  t.alike((await d.handle('themes.list')).result, [])
})

function yjs(text) {
  const doc = new Y.Doc()
  doc.getText('md').insert(0, text)
  return b4a.toString(Y.encodeStateAsUpdate(doc), 'base64')
}

test('dispatcher: update verification validates trust, platform and file', async function (t) {
  const key = crypto.keyPair()
  const storageDir = await tmp(t)
  const core = new SpacesCore({ storageDir, bootstrap: [], releaseKeys: [key.publicKey.toString('hex')] })
  await core.open()
  t.teardown(() => core.close())
  const dispatcher = createDispatcher(() => core)
  const file = path.join(storageDir, 'update.apk')
  fs.writeFileSync(file, 'verified APK')
  const manifest = {
    v: 1,
    version: '0.9.0',
    channel: 'stable',
    artifacts: [
      {
        platform: 'android-apk',
        file: 'update.apk',
        url: 'https://example.com/update.apk',
        size: 12,
        sha256: await sha256File(file)
      }
    ]
  }
  const params = {
    path: file,
    manifest: JSON.stringify(manifest),
    sig: signManifest(manifest, key.secretKey),
    platform: 'android-apk'
  }
  t.alike(await dispatcher.handle('updates.verifyFile', params), { ok: true, result: { ok: true, version: '0.9.0' } })
  for (const patch of [
    { sig: '00'.repeat(64) },
    { manifest: '{}' },
    { platform: 'server-tar' },
    { path: file + '.missing' }
  ]) {
    const result = await dispatcher.handle('updates.verifyFile', { ...params, ...patch })
    t.is(result.error.code, 'UPDATE_UNVERIFIED')
  }
  const trusted = core.releaseKeys
  core.releaseKeys = []
  t.is((await dispatcher.handle('updates.verifyFile', params)).error.code, 'UPDATE_UNVERIFIED', 'no trusted keys')
  core.releaseKeys = trusted
  fs.writeFileSync(file, 'corruptedAPK')
  t.is((await dispatcher.handle('updates.verifyFile', params)).error.code, 'UPDATE_UNVERIFIED', 'corrupted file')
  for (const name of ['path', 'manifest', 'sig', 'platform']) {
    const missing = { ...params }
    delete missing[name]
    t.is((await dispatcher.handle('updates.verifyFile', missing)).error.code, 'INVALID_INPUT', name + ' is required')
    t.is(
      (await dispatcher.handle('updates.verifyFile', { ...params, [name]: 42 })).error.code,
      'INVALID_INPUT',
      name + ' must be string'
    )
  }
  await core.ensurePersonalSpace()
  const versions = await dispatcher.handle('devices.versions', {})
  t.is(versions.ok, true)
  t.ok(Array.isArray(versions.result))
  t.is(versions.result[0].schema, require('../lib/constants').SCHEMA_VERSION)
})

test('dispatcher: join.cancel cancels a waiting code join and permits retry', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const a = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  const b = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await a.open()
  t.teardown(() => a.close())
  await b.open()
  t.teardown(() => b.close())
  const space = await a.createSharedSpace('Cancel')
  const lnk = await a.linkCreate({ spaceId: space.id })
  const requests = []
  a.on('event', (name, data) => {
    if (name === 'link.request') requests.push(data)
  })
  const d = createDispatcher(() => b)
  const joining = d.handle('join.withCode', { code: lnk.code })
  await waitFor(() => requests.length === 1, 60000)
  t.alike(await d.handle('join.cancel', {}), { ok: true, result: {} })
  const cancelled = await joining
  t.is(cancelled.ok, false)
  t.is(cancelled.error.code, 'JOIN_CANCELLED')
  t.absent(b._join, 'join state cleared')

  const retry = d.handle('join.withCode', { code: lnk.code })
  await waitFor(() => requests.length === 2, 60000)
  await a.linkRespond({ linkId: lnk.linkId, requestId: requests[1].requestId, allow: true })
  const joined = await retry
  t.is(joined.ok, true, 'new code join succeeds')
  t.is(joined.result.spaceId, space.id)
  t.alike(await d.handle('join.cancel', {}), { ok: true, result: {} }, 'cancel is idempotent')
  t.is((await d.handle('join.start', {})).error.code, 'UNKNOWN_METHOD', 'raw invite join remains unavailable')
})

test('dispatcher: spaces + folders + notes + search over RPC', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const d = createDispatcher(() => core)

  // ensure a personal space exists
  await core.ensurePersonalSpace()

  const listRes = await d.handle('spaces.list', {})
  t.is(listRes.ok, true)
  t.is(listRes.result.length, 1)
  const spaceId = listRes.result[0].spaceId

  const f = await d.handle('folders.create', { spaceId, name: 'Work' })
  t.is(f.ok, true)
  const folderId = f.result.folderId

  const n = await d.handle('notes.create', { spaceId, folderId, name: 'Ideas', update: yjs('Hello dispatcher') })
  t.is(n.ok, true)
  const noteId = n.result.noteId

  const get = await d.handle('notes.get', { spaceId, noteId })
  t.is(get.ok, true)
  t.is(get.result.body, 'Hello dispatcher')

  const search = await d.handle('search.query', { spaceId, query: 'dispatcher' })
  t.is(search.ok, true)
  t.alike(search.result.noteIds, [noteId])

  // unknown method
  const unknown = await d.handle('nope', {})
  t.is(unknown.ok, false)
  t.is(unknown.error.code, 'UNKNOWN_METHOD')

  // bad params
  const bad = await d.handle('notes.get', { spaceId })
  t.is(bad.ok, false)
  t.is(bad.error.code, 'INVALID_INPUT')
})

for (const liveSync of [true, false]) {
  test('dispatcher: notes.open/close/diff, liveSync=' + liveSync, async (t) => {
    const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [], liveSync })
    await core.open()
    t.teardown(() => core.close())
    const space = await core.createSharedSpace('Diff')
    const d = createDispatcher(() => core)
    const { folderId } = await core.folderCreate({ spaceId: space.id, name: 'F' })
    const { noteId } = await core.noteCreateText({ spaceId: space.id, folderId, name: 'N', text: 'diff text' })
    const params = { spaceId: space.id, noteId }
    t.alike(await d.handle('notes.open', params), { ok: true, result: {} })
    t.alike(await d.handle('notes.open', params), { ok: true, result: {} })
    const doc = new Y.Doc()
    const missing = await d.handle('notes.diff', {
      ...params,
      stateVector: b4a.toString(Y.encodeStateVector(doc), 'base64')
    })
    t.ok(missing.ok)
    Y.applyUpdate(doc, b4a.from(missing.result.update, 'base64'))
    t.is(doc.getText('md').toString(), 'diff text')
    const current = await d.handle('notes.diff', {
      ...params,
      stateVector: b4a.toString(Y.encodeStateVector(doc), 'base64')
    })
    t.alike(b4a.from(current.result.update, 'base64'), b4a.from([0, 0]), 'up-to-date vector returns empty update')
    doc.destroy()
    for (const method of ['notes.open', 'notes.close', 'notes.diff']) {
      t.is((await d.handle(method, { spaceId: space.id, noteId: 'bad' })).error.code, 'INVALID_INPUT')
    }
    t.is((await d.handle('notes.diff', { ...params, stateVector: '!!!!' })).error.code, 'INVALID_INPUT')
    t.is((await d.handle('notes.diff', { ...params, stateVector: '' })).error.code, 'INVALID_INPUT')
    t.alike(await d.handle('notes.close', params), { ok: true, result: {} })
    if (liveSync) t.is(space.openNotes.get(noteId), 1, 'one reference remains')
    t.alike(await d.handle('notes.close', params), { ok: true, result: {} })
    if (liveSync) t.absent(space.openNotes.has(noteId), 'last close unsubscribes')
  })
}

test('dispatcher: search waits for an index that is still building and shares its failure', async function (t) {
  t.timeout(60000)
  const SearchIndex = require('../lib/search-index')
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const spaceId = (await core.ensurePersonalSpace({ seed: false })).id
  const { folderId } = await core.folderCreate({ spaceId, name: 'F' })
  const { noteId } = await core.noteCreateText({ spaceId, folderId, name: 'N', text: 'needle in a haystack' })

  const orig = SearchIndex.prototype.build
  SearchIndex.prototype.build = async function (view) {
    await new Promise((resolve) => setTimeout(resolve, 20))
    return orig.call(this, view)
  }
  const d = createDispatcher(() => core)
  let built, found
  try {
    ;[built, found] = await Promise.all([
      d.handle('search.build', { spaceId }),
      d.handle('search.query', { spaceId, query: 'needle' })
    ])
  } finally {
    SearchIndex.prototype.build = orig
  }
  t.is(built.ok, true)
  t.alike(found.result.noteIds, [noteId], 'a query during the build sees the built index')

  const d2 = createDispatcher(() => core)
  SearchIndex.prototype.build = async function () {
    await new Promise((resolve) => setTimeout(resolve, 20))
    throw new Error('boom')
  }
  let results
  try {
    results = await Promise.all([
      d2.handle('search.query', { spaceId, query: 'needle' }),
      d2.handle('search.query', { spaceId, query: 'needle' })
    ])
  } finally {
    SearchIndex.prototype.build = orig
  }
  t.is(results[0].ok, false)
  t.is(results[1].ok, false, 'a waiter sees the build failure, not an empty result')
  t.alike((await d2.handle('search.query', { spaceId, query: 'needle' })).result.noteIds, [noteId], 'retried')
})

test('dispatcher: a write re-indexes only the notes that changed', async function (t) {
  t.timeout(60000)
  const reader = require('../lib/reader')
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const spaceId = (await core.ensurePersonalSpace({ seed: false })).id
  const { folderId } = await core.folderCreate({ spaceId, name: 'F' })
  const ids = []
  for (const text of ['alpha words', 'beta words', 'gamma words']) {
    ids.push((await core.noteCreateText({ spaceId, folderId, name: text, text })).noteId)
  }
  const d = createDispatcher(() => core)
  const query = async (q) => (await d.handle('search.query', { spaceId, query: q })).result.noteIds
  t.is((await query('words')).length, 3)

  const orig = reader.getNoteText
  const reads = []
  reader.getNoteText = async (view, noteId) => {
    reads.push(noteId)
    return orig(view, noteId)
  }
  t.teardown(() => {
    reader.getNoteText = orig
  })
  await core.noteUpdateText({ spaceId, noteId: ids[0], text: 'zebra words' })
  await waitFor(async () => (await query('zebra')).length === 1)
  t.absent(reads.includes(ids[1]) || reads.includes(ids[2]), 'unchanged notes are not read again')
  t.alike(await query('alpha'), [ids[0]], 'name still indexed')

  await core.noteRename({ spaceId, noteId: ids[1], name: 'renamed' })
  await waitFor(async () => (await query('renamed')).length === 1)
  await core.noteDelete({ spaceId, noteId: ids[2] })
  await waitFor(async () => (await query('gamma')).length === 0)
  t.alike((await query('words')).sort(), [ids[0], ids[1]].sort(), 'deleted note removed from the index')
})
