const test = require('brittle')
const tmp = require('test-tmp')
const { performance } = require('node:perf_hooks')
const SpacesCore = require('../lib/core')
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
  for (const s of core.spaces.values()) {
    if (s._isPersonal) return s
  }
  return null
}

async function noteBody(core, spaceId, noteId) {
  const list = await core.notesList({ spaceId })
  if (!list.some((n) => n.noteId === noteId)) return null
  return (await core.noteGet({ spaceId, noteId })).body
}

async function firstOrCreateFolder(core, spaceId) {
  const folders = await core.foldersList({ spaceId })
  if (folders.length) return folders[0].folderId
  const f = await core.folderCreate({ spaceId, name: 'Notes', order: 'a0' })
  return f.folderId
}

test('relay: offline hand-off via server', async function (t) {
  t.timeout(180000)
  const tn = await testnet(t)
  const a = await makeCore(t, tn, { platform: 'windows' })
  const s = await makeCore(t, tn, { platform: 'server' })

  await a.ensurePersonalSpace()
  await s.ensurePersonalSpace()

  const requests = []
  a.on('event', (name, data) => {
    if (name === 'link.request') requests.push(data)
  })
  const lnk = await a.accountLinkCreate()
  const joining = guard(s.accountLinkJoin({ code: lnk.code, deviceName: 'Always-on server' }))
  joining.catch(() => {})
  await waitFor(() => requests.length > 0, 60000)
  await a.linkRespond({ linkId: lnk.linkId, requestId: requests[0].requestId, allow: true })
  await joining

  const personalA = personalOf(a)
  const spaceId = personalA.id
  await waitFor(async () => {
    const personalS = personalOf(s)
    return personalS && personalS.id === spaceId && personalS.writable
  }, 60000)

  const folderId = await firstOrCreateFolder(a, spaceId)
  const { noteId } = await a.noteCreateText({ spaceId, folderId, name: 'Hand-off', order: 'a0', text: 'written by A' })
  await waitFor(async () => (await noteBody(s, spaceId, noteId)) === 'written by A', 60000)

  await a.close()
  const aClosedAt = performance.now()
  t.is(a.opened, false, 'A is closed')
  t.is(a.conns.size, 0, 'A has no connections after closing')

  const bDir = await tmp(t)
  const bOpenedAt = performance.now()
  const b = new SpacesCore({ storageDir: bDir, bootstrap: tn.bootstrap, platform: 'android' })
  await b.open()
  t.teardown(() => b.close())
  t.ok(bOpenedAt > aClosedAt, 'B is started only after A closed')

  const words = (await a.account.phraseGet()).words
  const r = await b.account.restore({ words, deviceName: 'B' })
  t.is(r.state, 'waiting-for-devices')

  await waitFor(async () => {
    const personalB = personalOf(b)
    if (!personalB || !personalB.writable || personalB.id !== spaceId) return false
    return (await noteBody(b, spaceId, noteId)) === 'written by A'
  }, 60000)

  t.is((await b.noteGet({ spaceId, noteId })).body, 'written by A', "B reads A's edit from S")
})

test('relay: shared space hand-off via server', async function (t) {
  t.timeout(240000)
  const tn = await testnet(t)
  const p1Desktop = await makeCore(t, tn, { platform: 'windows' })
  const s1 = await makeCore(t, tn, { platform: 'server' })

  await p1Desktop.ensurePersonalSpace()
  await s1.ensurePersonalSpace()

  const requests = []
  p1Desktop.on('event', (name, data) => {
    if (name === 'link.request') requests.push(data)
  })
  const lnk = await p1Desktop.accountLinkCreate()
  const joining = guard(s1.accountLinkJoin({ code: lnk.code, deviceName: 'P1 server' }))
  joining.catch(() => {})
  await waitFor(() => requests.length > 0, 60000)
  await p1Desktop.linkRespond({ linkId: lnk.linkId, requestId: requests[0].requestId, allow: true })
  await joining

  await waitFor(async () => (await p1Desktop.account.status()).devices.length === 2, 60000)

  const shared = await p1Desktop.createSharedSpace('Relay Shared')
  const spaceId = shared.id
  await waitFor(() => s1.spaces.has(spaceId) && s1.spaces.get(spaceId).writable, 60000)

  const words = (await p1Desktop.account.phraseGet()).words

  await p1Desktop.close()
  const p1ClosedAt = performance.now()
  t.is(p1Desktop.opened, false, 'P1 desktop is closed')
  t.is(p1Desktop.conns.size, 0, 'P1 desktop has no connections after closing')

  const invite = await s1.createInvite({ spaceId, role: 'editor' })

  const p2 = await makeCore(t, tn, { platform: 'android' })
  await p2.ensurePersonalSpace()
  await p2.joinSpace({ invite: invite.invite })
  await waitFor(() => p2.spaces.has(spaceId) && p2.spaces.get(spaceId).writable, 60000)

  const folderId = await firstOrCreateFolder(p2, spaceId)
  const { noteId } = await p2.noteCreateText({
    spaceId,
    folderId,
    name: 'From P2',
    order: 'a0',
    text: 'shared from P2'
  })
  await waitFor(async () => (await noteBody(s1, spaceId, noteId)) === 'shared from P2', 60000)

  await p2.close()
  const p2ClosedAt = performance.now()
  t.is(p2.conns.size, 0, 'P2 has no connections after closing')

  const p1AgainDir = await tmp(t)
  const p1AgainOpenedAt = performance.now()
  const p1Again = new SpacesCore({ storageDir: p1AgainDir, bootstrap: tn.bootstrap, platform: 'linux' })
  await p1Again.open()
  t.teardown(() => p1Again.close())
  t.ok(p1AgainOpenedAt > p2ClosedAt, 'P1 device starts only after P2 closed')

  const r = await p1Again.account.restore({ words, deviceName: 'P1 again' })
  t.is(r.state, 'waiting-for-devices')

  await waitFor(async () => {
    const personal = personalOf(p1Again)
    if (!personal || !personal.writable) return false
    if (!p1Again.spaces.has(spaceId)) return false
    return (await noteBody(p1Again, spaceId, noteId)) === 'shared from P2'
  }, 60000)

  t.is((await p1Again.noteGet({ spaceId, noteId })).body, 'shared from P2', 'P1 device gets P2 change from S1')
})
