const test = require('brittle')
const tmp = require('test-tmp')
const b4a = require('b4a')
const SpacesCore = require('../lib/core')
const reader = require('../lib/reader')
const { testnet, waitFor } = require('./helpers')

function guard(promise) {
  promise.catch(() => {})
  return promise
}

async function makeCore(t, tn, opts = {}) {
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap, platform: 'windows', ...opts })
  await core.open()
  t.teardown(() => core.close())
  return core
}

function personalOf(core) {
  for (const s of core.spaces.values()) if (s._isPersonal) return s
  return null
}

// Link `server` into `desktop`'s account (8-digit code + approval).
async function linkServer(t, desktop, server) {
  const requests = []
  desktop.on('event', (n, d) => {
    if (n === 'link.request') requests.push(d)
  })
  const lnk = await desktop.accountLinkCreate()
  const joining = guard(server.accountLinkJoin({ code: lnk.code, deviceName: 'Server' }))
  await waitFor(() => requests.length > 0, 60000)
  await desktop.linkRespond({ linkId: lnk.linkId, requestId: requests[0].requestId, allow: true })
  await joining
  await waitFor(async () => (await server.account.status()).devices.length === 2, 120000)
}

function seedStat(statusList, spaceId) {
  const entry = statusList.find((x) => x.spaceId === spaceId)
  return entry && entry.attachments ? entry.attachments : null
}

const b64 = (buf) => b4a.toString(b4a.from(buf), 'base64')

test('seedAttachments: server seeds an image and serves it after the author goes offline', async function (t) {
  t.timeout(240000)
  const tn = await testnet(t)
  const a = await makeCore(t, tn, { platform: 'windows' })
  const s = await makeCore(t, tn, { platform: 'server', seedAttachments: 'all' })

  await a.ensurePersonalSpace()
  await s.ensurePersonalSpace()
  await linkServer(t, a, s)

  const spaceId = personalOf(a).id
  await waitFor(async () => {
    const ps = personalOf(s)
    return !!ps && ps.id === spaceId && ps.writable
  }, 120000)

  const img = b4a.from('image bytes from A (server seed)')
  const { hash } = await a.attachmentPut({ spaceId, name: 'pic.png', mime: 'image/png', data: b64(img) })

  // S eagerly downloads the blob; have catches up to total.
  await waitFor(async () => {
    const att = seedStat(await s.syncStatus(), spaceId)
    return !!att && att.total >= 1 && att.have === att.total
  }, 60000)

  const words = (await a.account.phraseGet()).words
  await a.close()
  t.is(a.opened, false, 'A is closed')

  // B (a fresh device) restores and reads the image from S, with A offline.
  const b = await makeCore(t, tn, { platform: 'android' })
  await b.account.restore({ words, deviceName: 'B' })
  await waitFor(async () => (await b.account.status()).account.state === 'ready', 120000)
  await waitFor(async () => {
    const bs = personalOf(b)
    return !!bs && bs.writable && bs.id === spaceId
  }, 120000)

  const got = await b.attachmentGet({ spaceId, hash })
  t.is(got.data, b64(img), 'B reads identical bytes from S')
})

test('seedAttachments: a soft-deleted attachment is not downloaded', async function (t) {
  t.timeout(180000)
  const tn = await testnet(t)
  const a = await makeCore(t, tn, { platform: 'windows' })
  await a.ensurePersonalSpace()
  const spaceId = personalOf(a).id

  // Put then delete BEFORE the server joins, so the server only ever sees the
  // soft-deleted record and must skip it.
  const { hash } = await a.attachmentPut({
    spaceId,
    name: 'gone.png',
    mime: 'image/png',
    data: b64(b4a.from('doomed image'))
  })
  await a.attachmentDelete({ spaceId, hash })

  const s = await makeCore(t, tn, { platform: 'server', seedAttachments: 'all' })
  await s.ensurePersonalSpace()
  await linkServer(t, a, s)
  await waitFor(async () => {
    const ps = personalOf(s)
    return !!ps && ps.id === spaceId && ps.writable
  }, 120000)

  // Give the seeder a chance to run; the deleted record is excluded entirely.
  await waitFor(async () => {
    const att = seedStat(await s.syncStatus(), spaceId)
    return !!att && att.total === 0 && att.have === 0
  }, 60000)

  const list = await s.attachmentsList({ spaceId })
  const rec = list.find((x) => x.hash === hash)
  t.ok(rec && rec.deleted, 'the record is soft-deleted on the server')
})

test('seedAttachments: a core without the option downloads nothing eagerly', async function (t) {
  t.timeout(240000)
  const tn = await testnet(t)
  const a = await makeCore(t, tn, { platform: 'windows' })
  const s = await makeCore(t, tn, { platform: 'server', seedAttachments: 'all' })

  await a.ensurePersonalSpace()
  await s.ensurePersonalSpace()
  await linkServer(t, a, s)

  const spaceId = personalOf(a).id
  await waitFor(async () => {
    const ps = personalOf(s)
    return !!ps && ps.id === spaceId && ps.writable
  }, 120000)

  const { hash } = await a.attachmentPut({
    spaceId,
    name: 'big.png',
    mime: 'image/png',
    data: Buffer.alloc(256 * 1024, 7).toString('base64')
  })

  await waitFor(async () => {
    const att = seedStat(await s.syncStatus(), spaceId)
    return !!att && att.total >= 1 && att.have === att.total
  }, 60000)

  const words = (await a.account.phraseGet()).words
  await a.close()

  const b = await makeCore(t, tn, { platform: 'android' })
  await b.account.restore({ words, deviceName: 'B' })
  await waitFor(async () => (await b.account.status()).account.state === 'ready', 120000)
  await waitFor(async () => {
    const bs = personalOf(b)
    return !!bs && bs.writable && bs.id === spaceId
  }, 120000)
  await waitFor(async () => {
    const att = await reader.getAttachment(b.spaces.get(spaceId).view, hash)
    return !!att
  }, 60000)

  // B is not seeding, so it reports no seeding progress.
  t.is(seedStat(await b.syncStatus(), spaceId), null, 'B (no option) reports no seeding progress')

  // B never eagerly downloaded the blob: with A and S gone, an on-demand read
  // fails rather than being served from B's own store.
  await s.close()
  let failed = false
  try {
    await b.attachmentGet({ spaceId, hash, timeoutMs: 3000 })
  } catch (err) {
    failed = /NOT_FOUND/.test(err.code || err.message || '')
  }
  t.ok(failed, 'B cannot serve the blob it never eagerly downloaded')
})

test('seedAttachments: close() during seeding finishes without unhandled rejections', async function (t) {
  t.timeout(180000)
  const tn = await testnet(t)
  const a = await makeCore(t, tn, { platform: 'windows' })
  const s = await makeCore(t, tn, { platform: 'server', seedAttachments: 'all' })

  await a.ensurePersonalSpace()
  await s.ensurePersonalSpace()
  await linkServer(t, a, s)

  const spaceId = personalOf(a).id
  await waitFor(async () => {
    const ps = personalOf(s)
    return !!ps && ps.id === spaceId && ps.writable
  }, 120000)

  // A burst of images keeps the seeder busy, then we close mid-flight.
  for (let i = 0; i < 5; i++) {
    await a.attachmentPut({
      spaceId,
      name: `img${i}.png`,
      mime: 'image/png',
      data: Buffer.alloc(128 * 1024, i + 1).toString('base64')
    })
  }
  await s.close()
  t.is(s.opened, false, 'S closed cleanly during seeding')
})

// C1: a blob above the server's cap is not downloaded (it still syncs between devices)
test('seedAttachments: a blob above maxBlobBytes is not downloaded by the server', async function (t) {
  t.timeout(240000)
  const tn = await testnet(t)
  const a = await makeCore(t, tn, { platform: 'windows' })
  const s = await makeCore(t, tn, { platform: 'server', seedAttachments: 'all', maxBlobBytes: 64 * 1024 })

  await a.ensurePersonalSpace()
  await s.ensurePersonalSpace()
  await linkServer(t, a, s)

  const spaceId = personalOf(a).id
  await waitFor(async () => {
    const ps = personalOf(s)
    return !!ps && ps.id === spaceId && ps.writable
  }, 120000)

  await a.attachmentPut({ spaceId, name: 'small.png', mime: 'image/png', data: b64(Buffer.alloc(1024, 1)) })
  await a.attachmentPut({ spaceId, name: 'huge.png', mime: 'image/png', data: b64(Buffer.alloc(256 * 1024, 2)) })

  await waitFor(async () => {
    const att = seedStat(await s.syncStatus(), spaceId)
    return !!att && att.total === 2 && att.have >= 1
  }, 60000)
  await new Promise((r) => setTimeout(r, 4000)) // time for the seeder to wrongly fetch the big one
  const att = seedStat(await s.syncStatus(), spaceId)
  t.is(att.total, 2, 'both attachments are known')
  t.is(att.have, 1, 'only the attachment under the cap was downloaded')
})
