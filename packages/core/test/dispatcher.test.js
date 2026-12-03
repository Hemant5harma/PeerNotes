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
