import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createMcpConfig } from '../src/mcp-config.ts'

const nodeRequire = createRequire(import.meta.url)
const SpacesCore = nodeRequire('@peernotes/core').SpacesCore
const createTestnet = nodeRequire('hyperdht/testnet')

const silent = () => ({ log() {} })
const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'server-mcp-config-test-'))

function guard(p) {
  p.catch(() => {})
  return p
}

async function waitFor(fn, ms) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('waitFor timed out')
}

function personalOf(core) {
  for (const s of core.spaces.values()) if (s._isPersonal) return s
  return null
}

async function main() {
  const tn = await createTestnet(3)
  const a = new SpacesCore({
    storageDir: fs.mkdtempSync(path.join(tmpBase, 'a-')),
    bootstrap: tn.bootstrap,
    platform: 'windows'
  })
  await a.open()
  await a.ensurePersonalSpace()

  const s = new SpacesCore({
    storageDir: fs.mkdtempSync(path.join(tmpBase, 's-')),
    bootstrap: tn.bootstrap,
    platform: 'server'
  })
  await s.open()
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
  await waitFor(async () => {
    const p = personalOf(s)
    return !!p && p.writable && p.id === personalOf(a).id
  }, 120000)

  const personalId = personalOf(a).id
  let sid
  await waitFor(async () => {
    const { devices } = await a.account.devices()
    const serverDev = devices.find((d) => !d.thisDevice)
    if (serverDev) {
      sid = serverDev.deviceId
      return true
    }
    return false
  }, 60000)
  assert.ok(sid, 'server device listed on A')

  const cfg = createMcpConfig(s, silent())
  await cfg.refresh()
  assert.deepEqual(cfg.getPermissions().spaces, {}, 'default deny (no setting)')
  assert.equal(cfg.effective().enabled, false, 'effective disabled by default')

  cfg.start()

  // Grant read access from the desktop.
  await a.settingPut({
    spaceId: personalId,
    key: `device.${sid}.mcp`,
    value: { v: 1, enabled: true, spaces: { [personalId]: 'read' } }
  })
  await waitFor(() => cfg.getPermissions().spaces[personalId] === 'read', 15000)
  assert.equal(cfg.getPermissions().spaces[personalId], 'read', 'read grant applied')
  assert.equal(cfg.getPermissions().askBeforeEachWrite, false, 'askBeforeEachWrite forced false')

  // An invalid value reverts to deny.
  await a.settingPut({ spaceId: personalId, key: `device.${sid}.mcp`, value: { enabled: true, spaces: 'nonsense' } })
  await waitFor(() => cfg.getPermissions().spaces[personalId] === undefined, 15000)
  assert.equal(cfg.getPermissions().spaces[personalId], undefined, 'invalid value -> deny')

  // A 50-space value stays well under MAX_SETTINGS_VALUE and is accepted.
  {
    const spaces = {}
    for (let i = 0; i < 50; i++) spaces['sp' + String(i).padStart(64, '0')] = 'read'
    await a.settingPut({ spaceId: personalId, key: `device.${sid}.mcp`, value: { v: 1, enabled: true, spaces } })
    await waitFor(() => cfg.getPermissions().spaces[Object.keys(spaces)[0]] === 'read', 15000)
    assert.equal(cfg.getPermissions().spaces[Object.keys(spaces)[0]], 'read', '50-space value applied')
  }

  cfg.stop()
  await a.close()
  await s.close()
  await tn.destroy()
  console.log('mcp-config tests passed')
}

await main().catch((err) => {
  console.error(err)
  process.exit(1)
})
