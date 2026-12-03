const test = require('brittle')
const tmp = require('test-tmp')
const fs = require('fs')
const path = require('path')
const b4a = require('b4a')
const crypto = require('hypercore-crypto')
const SpacesCore = require('../lib/core')
const reader = require('../lib/reader')
const { waitFor } = require('./helpers')

const encode = (loc) => b4a.toString(b4a.from(JSON.stringify(loc)), 'base64')
const decode = (att) => JSON.parse(b4a.toString(b4a.from(att.blob, 'base64')))
const marker = (name) => b4a.from('PEERNOTES_PRIVATE_ATTACHMENT_' + name + '_7a6e231fc4a89b'.repeat(8))
const dataOf = (bytes) => b4a.toString(bytes, 'base64')

async function open(t, dir, opts = {}) {
  const core = new SpacesCore({ storageDir: dir || (await tmp(t)), bootstrap: [], ...opts })
  await core.open()
  t.teardown(() => core.close())
  return core
}

// Always run after closing SpacesCore, including its root Corestore. Scan every
// file, including RocksDB WALs and tables, rather than just Hypercore blocks.
function diskHits(dir, bytes) {
  const hits = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) hits.push(...diskHits(file, bytes))
    else if (fs.readFileSync(file).includes(bytes)) hits.push(file)
  }
  return hits
}

function connect(t, a, b) {
  const s1 = a.store.replicate(true)
  const s2 = b.store.replicate(false)
  s1.pipe(s2).pipe(s1)
  const stop = () => {
    s1.destroy()
    s2.destroy()
  }
  t.teardown(stop)
  return stop
}

// Direct Corestore replication keeps these tests deterministic and offline;
// the normal invite/network path is also covered by attachment.test.js.
async function peer(t, a, space, opts = {}) {
  const b = await open(t, null, opts)
  const localId = b.registry.createLocalId()
  const entry = { localId, key: space.id, name: 'Peer', addedAt: Date.now() }
  b.registry.saveSecret(localId, { encryptionKey: space.encryptionKeyHex })
  b.registry.addEntry(entry)
  const bs = await b._openSpace(entry)
  const stop = connect(t, a, b)
  await waitFor(async () => {
    await bs.base.update()
    return !!(await reader.getMeta(bs.view))
  })
  return { b, bs, stop }
}

async function awaitRecord(space, hash, predicate = () => true) {
  await waitFor(async () => {
    await space.base.update()
    const att = await reader.getAttachment(space.view, hash)
    return att && predicate(att)
  })
}

test('attachment encryption: new writes are encrypted on disk with a distinct local key', async (t) => {
  t.timeout(60000)
  const core = await open(t)
  const space = await core.ensurePersonalSpace({ seed: false })
  const bytes = marker('new')
  const { hash } = await core.attachmentPut({
    spaceId: space.id,
    name: 'new.bin',
    mime: 'application/octet-stream',
    data: dataOf(bytes)
  })
  const att = await reader.getAttachment(space.view, hash)
  t.is(decode(att).e, 1, 'encrypted locator')
  t.alike(
    space.blobKey,
    crypto.hash([b4a.from('peernotes/blob-encryption/v1'), space.base.encryptionKey]),
    'domain-separated key'
  )
  t.ok(space.blobsStore.storage === core.store.storage, 'compaction targets root storage')
  t.is((await core.attachmentGet({ spaceId: space.id, hash })).data, dataOf(bytes))
  await core.close()
  t.alike(diskHits(core.storageDir, bytes), [], 'marker absent from every storage file')
})

test('attachment encryption: peers decrypt and store only ciphertext', async (t) => {
  t.timeout(60000)
  const a = await open(t)
  const space = await a.createSharedSpace('Encrypted')
  const { b, bs } = await peer(t, a, space)
  const bytes = marker('replication')
  const { hash } = await a.attachmentPut({
    spaceId: space.id,
    name: 'new.bin',
    mime: 'application/octet-stream',
    data: dataOf(bytes)
  })
  await awaitRecord(bs, hash)
  t.is(
    (await b.attachmentGet({ spaceId: space.id, hash, timeoutMs: 5000 })).data,
    dataOf(bytes),
    'peer decrypts identical bytes'
  )
  await b.close()
  await a.close()
  t.alike(diskHits(b.storageDir, bytes), [], 'replica marker absent from every file')
})

test('attachment encryption: a record without the encrypted locator is rejected', async (t) => {
  t.timeout(60000)
  const core = await open(t)
  const space = await core.ensurePersonalSpace({ seed: false })
  const bytes = marker('plain_locator')
  const { hash } = await core.attachmentPut({
    spaceId: space.id,
    name: 'new.bin',
    mime: 'application/octet-stream',
    data: dataOf(bytes)
  })
  const att = await reader.getAttachment(space.view, hash)
  const { e, ...loc } = decode(att)
  t.is(e, 1, 'stored locator is encrypted')
  await t.exception(() =>
    space.write('attachment.add', {
      hash,
      name: att.name,
      mime: att.mime,
      size: att.size,
      stored: att.stored,
      blob: encode(loc),
      blobsKey: att.blobsKey,
      thumb: null
    })
  )
  t.is(await space.attachmentBytes({ ...att, blob: encode(loc) }), null, 'a plain locator is never read')
  t.alike(await space.attachmentBytes(att), bytes, 'the encrypted record still reads')
})
