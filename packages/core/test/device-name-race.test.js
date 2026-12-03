const test = require('brittle')
const tmp = require('test-tmp')
const SpacesCore = require('../lib/core')
const reader = require('../lib/reader')
const { testnet } = require('./helpers')

// Regression: server-restore.test.js sometimes listed the linked server as
// "Always-on server" (its default label) instead of the name it linked with.
// An announce that started on the device's own first Personal space was still
// running when linking replaced that space and set the name; when it resumed it
// copied the old space's default label back into the device name.

function personalOf(core) {
  for (const s of core.spaces.values()) if (s._isPersonal) return s
  return null
}

test('device name: an announce for a replaced Personal space does not overwrite the new name', async function (t) {
  t.timeout(60000)
  const tn = await testnet(t)
  const s = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap, platform: 'server' })
  await s.open()
  t.teardown(() => s.close())
  await s.ensurePersonalSpace()
  const old = personalOf(s)
  t.is(
    (await reader.getDevice(old.view, old.myWriter)).label,
    'Always-on server',
    'the first Personal space has the default label'
  )

  // An announce for the first Personal space is in flight…
  const stale = s.account.ensureAnnounced()
  // …while linking hands this device a new Personal space and its chosen name.
  old._isPersonal = false
  s.account.data.deviceName = 'Server'
  await stale

  t.is(s.account.data.deviceName, 'Server', 'the name chosen while linking is kept')
})
