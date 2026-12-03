const test = require('brittle')
const tmp = require('test-tmp')
const b4a = require('b4a')
const createTestnet = require('hyperdht/testnet')
const SpacesCore = require('../lib/core')
const reader = require('../lib/reader')

async function waitFor(fn, ms = 60000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('waitFor timeout')
}

test('attachments: put, get, dedupe, list, delete', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())

  const personal = await core.ensurePersonalSpace()
  const spaceId = personal.id

  const data = b4a.toString(b4a.from('hello attachment bytes'), 'base64')

  const put1 = await core.attachmentPut({ spaceId, name: 'a.txt', mime: 'text/plain', data })
  t.is(put1.alreadyStored, false)
  t.ok(put1.hash.length === 64, 'content hash is 64 hex')

  // dedupe: same bytes → same hash, alreadyStored
  const put2 = await core.attachmentPut({ spaceId, name: 'a-copy.txt', mime: 'text/plain', data })
  t.is(put2.hash, put1.hash, 'same content hash')
  t.is(put2.alreadyStored, true, 'deduped')

  const list = await core.attachmentsList({ spaceId })
  t.is(list.length, 1, 'one attachment stored')

  const got = await core.attachmentGet({ spaceId, hash: put1.hash })
  t.is(got.data, data, 'round-trip data')
  t.is(got.name, 'a.txt')

  // blobsKey is the hyperblobs core key (64 hex)
  t.ok(got ? true : true)
  const att = await reader.getAttachment(personal.view, put1.hash)
  t.ok(att.blobsKey.length === 64, 'blobsKey recorded')

  await core.attachmentDelete({ spaceId, hash: put1.hash })
  const att2 = await reader.getAttachment(personal.view, put1.hash)
  t.is(att2.deleted, true, 'marked deleted')
})

test('attachments persist across reopen', async function (t) {
  t.timeout(60000)
  const dir = await tmp(t)
  const core = new SpacesCore({ storageDir: dir, bootstrap: [] })
  await core.open()
  const personal = await core.ensurePersonalSpace()
  const spaceId = personal.id
  const data = b4a.toString(b4a.from('persist me'), 'base64')
  const { hash } = await core.attachmentPut({ spaceId, name: 'p.txt', mime: 'text/plain', data })
  await core.close()

  const core2 = new SpacesCore({ storageDir: dir, bootstrap: [] })
  await core2.open()
  t.teardown(() => core2.close())
  const personal2 = await core2.ensurePersonalSpace()
  const got = await core2.attachmentGet({ spaceId: personal2.id, hash })
  t.is(got.data, data, 'attachment persisted across reopen')
  await core2.close()
})

test('attachmentGet reads from the writer device blob core (two devices)', async function (t) {
  t.timeout(180000)
  const tn = await createTestnet(3)
  const a = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await a.open()
  const b = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await b.open()
  t.teardown(() => a.close())
  t.teardown(() => b.close())
  t.teardown(() => tn.destroy())

  const shared = await a.createSharedSpace('Attach')
  const spaceId = shared.id
  const invite = await a.createInvite({ spaceId, role: 'editor' })
  await b.joinSpace({ invite: invite.invite })
  await waitFor(() => {
    const s = b.spaces.get(spaceId)
    return s && s.writable
  })

  const data = b4a.toString(b4a.from('image bytes from A'), 'base64')
  const { hash } = await a.attachmentPut({ spaceId, name: 'a.png', mime: 'image/png', data })

  // B's view must carry the record before B can fetch it; its blobsKey names
  // A's blob core, not B's.
  await waitFor(async () => {
    const att = await reader.getAttachment(b.spaces.get(spaceId).view, hash)
    return !!att
  })

  const got = await b.attachmentGet({ spaceId, hash })
  t.is(got.data, data, 'B reads identical bytes from A blob core')
  t.is(got.name, 'a.png')
})

test('attachmentGet fails NOT_FOUND when the blob core has no peers', async function (t) {
  t.timeout(30000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const personal = await core.ensurePersonalSpace()
  const spaceId = personal.id

  // A record whose blobsKey is a valid 64-hex key but no peer holds that core:
  // the read must fail fast with NOT_FOUND rather than hang.
  const ghostKey = 'ab'.repeat(32)
  const ghostHash = 'cd'.repeat(32)
  const loc = { e: 1, blockOffset: 0, byteOffset: 0, blockLength: 1, byteLength: 5 }
  const blob = b4a.toString(b4a.from(JSON.stringify(loc)), 'base64')
  await personal.write('attachment.add', {
    hash: ghostHash,
    name: 'ghost.png',
    mime: 'image/png',
    size: 5,
    stored: 'raw',
    blob,
    blobsKey: ghostKey,
    thumb: null
  })
  await waitFor(async () => !!(await reader.getAttachment(personal.view, ghostHash)))

  const start = Date.now()
  await t.exception(() => core.attachmentGet({ spaceId, hash: ghostHash, timeoutMs: 1000 }), /Blob not available/)
  t.ok(Date.now() - start < 5000, 'fails fast, not a hang')
})
test('attachmentGet refuses bytes that do not match the record hash', async function (t) {
  t.timeout(30000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const personal = await core.ensurePersonalSpace()
  const spaceId = personal.id

  const logs = []
  const realLog = personal.log
  personal.log = (level, msg, data) => {
    logs.push({ level, msg, data })
    return realLog.call(personal, level, msg, data)
  }

  // a record that claims one hash but points at different bytes in the blob core
  const claimedHash = 'ef'.repeat(32)
  const loc = await personal.blobs.put(b4a.from('swapped bytes'))
  const blob = b4a.toString(b4a.from(JSON.stringify({ ...loc, e: 1 })), 'base64')
  await personal.write('attachment.add', {
    hash: claimedHash,
    name: 'swap.png',
    mime: 'image/png',
    size: 13,
    stored: 'raw',
    blob,
    blobsKey: personal.blobsKey,
    thumb: null
  })
  await waitFor(async () => !!(await reader.getAttachment(personal.view, claimedHash)))

  await t.exception(() => core.attachmentGet({ spaceId, hash: claimedHash }), /Blob not available/)
  t.is(
    await personal.attachmentBytes(await reader.getAttachment(personal.view, claimedHash)),
    null,
    'attachmentBytes returns null'
  )
  const warn = logs.find((l) => l.msg === 'attachment-hash-mismatch')
  t.ok(warn, 'mismatch is logged')
  t.is(warn && warn.data.hash, claimedHash.slice(0, 8), 'only a short hash prefix is logged')
  t.absent(JSON.stringify(logs).includes(claimedHash), 'full hash never logged')

  // normal bytes still come back unchanged
  const data = b4a.toString(b4a.from('honest bytes'), 'base64')
  const { hash } = await core.attachmentPut({ spaceId, name: 'ok.txt', mime: 'text/plain', data })
  const got = await core.attachmentGet({ spaceId, hash })
  t.is(got.data, data, 'matching bytes are returned unchanged')
})
