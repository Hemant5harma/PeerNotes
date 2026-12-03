const test = require('brittle')
const tmp = require('test-tmp')
const SpacesCore = require('../lib/core')
const { testnet, waitFor } = require('./helpers')

function guard(promise) {
  promise.catch(() => {})
  return promise
}

async function makeCore(t, tn, opts = {}) {
  const storageDir = opts.storageDir || (await tmp(t))
  const core = new SpacesCore({ storageDir, bootstrap: tn.bootstrap, platform: 'windows', ...opts })
  await core.open()
  t.teardown(() => core.close())
  return core
}

function personalOf(core) {
  for (const s of core.spaces.values()) if (s._isPersonal) return s
  return null
}

test('restore from phrase completes via always-on server while desktop is offline', async function (t) {
  t.timeout(240000)
  const tn = await testnet(t)

  const a = await makeCore(t, tn, { platform: 'windows' })
  const s = await makeCore(t, tn, { platform: 'server' })

  await a.ensurePersonalSpace()
  await s.ensurePersonalSpace()

  const requests = []
  a.on('event', (n, d) => {
    if (n === 'link.request') requests.push(d)
  })

  const lnk = await a.accountLinkCreate()
  const joining = guard(s.accountLinkJoin({ code: lnk.code, deviceName: 'Server' }))
  await waitFor(() => requests.length > 0, 60000)
  await a.linkRespond({ linkId: lnk.linkId, requestId: requests[0].requestId, allow: true })
  await joining

  // Wait until S is fully linked and holds the shared Personal space.
  await waitFor(() => personalOf(s) && personalOf(s).writable, 120000)
  await waitFor(async () => (await s.account.status()).devices.length === 2, 120000)
  await waitFor(async () => (await a.account.status()).devices.length === 2, 120000)

  t.is(a.personId, s.personId, 'A and S share one account')
  t.is((await a.account.status()).devices.length, 2, 'A sees two account devices')
  t.is((await s.account.status()).devices.length, 2, 'S sees two account devices')
  t.ok(personalOf(s), 'S holds the Personal space')

  const personalSpaceId = personalOf(s).id

  // Get A's recovery phrase before A goes offline.
  const words = (await a.account.phraseGet()).words
  t.is(words.length, 24, 'recovery phrase has 24 words')

  // Close A and confirm it is really offline.
  await a.close()
  t.is(a.conns.size, 0, 'A has no open connections after close')
  t.is(a.opened, false, 'A is not opened')
  t.absent(a.swarm, 'A swarm is destroyed')

  // Create a fresh core and restore from A's phrase.
  const c = await makeCore(t, tn, { platform: 'windows' })
  await c.ensurePersonalSpace()
  const restoreRes = await c.account.restore({ words, deviceName: 'Restored PC' })
  t.is(restoreRes.state, 'waiting-for-devices', 'restore starts waiting')

  // Restore should complete using S as the online device.
  await waitFor(async () => (await c.account.status()).account.state === 'ready', 180000)
  await waitFor(() => personalOf(c) && personalOf(c).writable, 120000)

  const st = await c.account.status()
  t.is(st.devices.length, 3, 'C sees all three account devices')
  const serverDev = st.devices.find((d) => !d.thisDevice && d.online && d.name === 'Server')
  t.ok(serverDev, 'C lists S as an online device')

  const cSpaces = await c.listSpaces()
  t.ok(
    cSpaces.some((sp) => sp.spaceId === personalSpaceId),
    'C sees the Personal space'
  )
})
