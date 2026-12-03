const test = require('brittle')
const tmp = require('test-tmp')
const SpacesCore = require('../lib/core')
const createDispatcher = require('../lib/dispatcher')
const { normalizeDeviceMcp, deviceMcpKey } = require('../lib/device-mcp')
const { testnet, waitFor } = require('./helpers')

const DENY = { v: 1, enabled: false, spaces: {}, askBeforeEachWrite: false }

function guard(promise) {
  promise.catch(() => {})
  return promise
}

async function makeCore(t, tn, platform) {
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap, platform })
  await core.open()
  t.teardown(() => core.close())
  return core
}

// desktop `a` linked with a `server` core `b`; resolves the server's deviceId.
async function pair(t) {
  const tn = await testnet(t)
  const a = await makeCore(t, tn, 'windows')
  const b = await makeCore(t, tn, 'server')
  await a.ensurePersonalSpace()
  await b.ensurePersonalSpace()
  const requests = []
  a.on('event', (n, d) => {
    if (n === 'link.request') requests.push(d)
  })
  const lnk = await a.accountLinkCreate()
  const joining = guard(b.accountLinkJoin({ code: lnk.code, deviceName: undefined }))
  await waitFor(() => requests.length > 0, 60000)
  await a.linkRespond({ linkId: lnk.linkId, requestId: requests[0].requestId, allow: true })
  await joining
  let server = null
  await waitFor(async () => {
    const { devices } = await a.account.devices()
    server = devices.find((d) => d.kind === 'server') || null
    return !!server
  }, 60000)
  const me = (await a.account.devices()).devices.find((d) => d.thisDevice)
  const personal = [...a.spaces.values()].find((s) => s._isPersonal)
  return { a, b, serverId: server.deviceId, desktopId: me.deviceId, personal }
}

test('normalizeDeviceMcp: table', function (t) {
  const cases = [
    [undefined, DENY],
    [null, DENY],
    ['x', DENY],
    [[], DENY],
    [{}, DENY],
    [{ enabled: true }, DENY],
    [{ enabled: true, spaces: [] }, DENY],
    [{ enabled: 'yes', spaces: {} }, DENY],
    [{ enabled: false, spaces: { a: 'write' } }, DENY],
    [
      { enabled: true, spaces: {} },
      { ...DENY, enabled: true }
    ],
    [
      { enabled: true, spaces: { a: 'read', b: 'write', c: 'off', d: 'admin', e: 5 } },
      { ...DENY, enabled: true, spaces: { a: 'read', b: 'write' } }
    ],
    [
      { v: 9, enabled: true, spaces: { a: 'read' }, askBeforeEachWrite: true },
      { ...DENY, enabled: true, spaces: { a: 'read' } }
    ]
  ]
  for (const [raw, want] of cases) t.alike(normalizeDeviceMcp(raw), want, JSON.stringify(raw))
})

test('deviceMcp: get default, set/get round-trip, server reads the same value', async function (t) {
  t.timeout(240000)
  const { a, b, serverId, personal } = await pair(t)
  t.alike(await a.deviceMcpGet({ deviceId: serverId }), DENY, 'default deny when unset')

  const shared = await a.createSharedSpace('Shared')
  const spaceId = shared.id
  const written = await a.deviceMcpSet({
    deviceId: serverId,
    value: { enabled: true, spaces: { [spaceId]: 'write', [personal.id]: 'read' }, askBeforeEachWrite: true }
  })
  t.alike(
    written,
    { v: 1, enabled: true, spaces: { [spaceId]: 'write', [personal.id]: 'read' }, askBeforeEachWrite: false },
    'forces v1 and askBeforeEachWrite false'
  )
  t.alike(await a.deviceMcpGet({ deviceId: serverId }), written, 'round-trip')

  const bPersonal = [...b.spaces.values()].find((s) => s._isPersonal)
  await waitFor(async () => {
    const v = await b.settingGet({ spaceId: bPersonal.id, key: deviceMcpKey(serverId) })
    return v && v.enabled === true
  }, 60000)
  t.alike(
    await b.settingGet({ spaceId: bPersonal.id, key: deviceMcpKey(serverId) }),
    written,
    'server-side settingGet equals what was written'
  )
})

test('deviceMcp: set validation', async function (t) {
  t.timeout(240000)
  const { a, desktopId, serverId, personal } = await pair(t)
  const code = async (p) => {
    try {
      await p
      return null
    } catch (e) {
      return e.code
    }
  }
  t.is(
    await code(a.deviceMcpSet({ deviceId: desktopId, value: { enabled: true, spaces: {} } })),
    'NOT_FOUND',
    'non-server device'
  )
  t.is(
    await code(a.deviceMcpSet({ deviceId: 'f'.repeat(64), value: { enabled: true, spaces: {} } })),
    'NOT_FOUND',
    'unknown device'
  )
  t.is(
    await code(a.deviceMcpSet({ deviceId: serverId, value: { enabled: true, spaces: { [personal.id]: 'admin' } } })),
    'INVALID_INPUT',
    'bad level'
  )
  t.is(
    await code(a.deviceMcpSet({ deviceId: serverId, value: { enabled: true, spaces: { ['a'.repeat(64)]: 'read' } } })),
    'INVALID_INPUT',
    'unknown space'
  )
  t.is(
    await code(a.deviceMcpSet({ deviceId: serverId, value: { enabled: 'yes', spaces: {} } })),
    'INVALID_INPUT',
    'enabled not boolean'
  )
  t.is(await code(a.deviceMcpSet({ deviceId: serverId, value: { enabled: true } })), 'INVALID_INPUT', 'spaces missing')
  t.alike(await a.deviceMcpGet({ deviceId: serverId }), DENY, 'nothing was written')

  const d = createDispatcher(() => a)
  const bad = await d.handle('account.device.mcp.set', { deviceId: 'nope', value: {} })
  t.is(bad.ok, false, 'dispatcher rejects bad deviceId')
  const ok = await d.handle('account.device.mcp.get', { deviceId: serverId })
  t.alike(ok.result, DENY, 'dispatcher get')
})
