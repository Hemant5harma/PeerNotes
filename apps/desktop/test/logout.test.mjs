// Log out of this device: dialog steps and the
// main-process settings cleanup.
//   cd apps/desktop && npm test
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { canErase, ERASE_WORD, logoutParams, stepAfter, stopSyncingParams } from '@peernotes/shared/logout'

const require = createRequire(import.meta.url)
const { settingsAfterErase } = require('../main/erase.js')

// ---------- results -> dialog steps ----------
assert.deepEqual(stepAfter({ erased: true, removalDelivered: true }), { kind: 'done' })
assert.deepEqual(stepAfter({ erased: false, lastDevice: true, phraseSaved: false }), {
  kind: 'lastDevice',
  phraseSaved: false
})
assert.deepEqual(stepAfter({ erased: false, lastDevice: true, phraseSaved: true }), {
  kind: 'lastDevice',
  phraseSaved: true
})
assert.deepEqual(stepAfter({ erased: false, removalDelivered: false }), { kind: 'notDelivered' })
assert.deepEqual(stepAfter({ erased: false, removalDelivered: false, reason: 'not-removeable' }), {
  kind: 'notDelivered'
})

// ---------- what each step sends ----------
assert.deepEqual(logoutParams({ kind: 'confirm' }), {}, 'first attempt neither forces nor confirms')
assert.deepEqual(logoutParams({ kind: 'notDelivered' }), { force: true }, 'Erase anyway forces')
const last = { kind: 'lastDevice', phraseSaved: false }
assert.deepEqual(logoutParams(last, 'erase'), { confirm: ERASE_WORD })
assert.deepEqual(logoutParams(last, '  ERASE '), { confirm: ERASE_WORD }, 'trimmed, case-insensitive')
assert.deepEqual(logoutParams(last, 'delete'), {}, 'any other word sends no confirmation')

// ---------- the last-device button waits for the word ----------
assert.equal(canErase(last, ''), false)
assert.equal(canErase(last, 'eras'), false)
assert.equal(canErase(last, 'erase'), true)
assert.equal(canErase({ kind: 'confirm' }, ''), true, 'other steps need no typing')

// ---------- Stop syncing ----------
assert.deepEqual(stopSyncingParams('d1', true), { deviceId: 'd1', erase: true })
assert.deepEqual(stopSyncingParams('d1', false), { deviceId: 'd1', erase: false })

// ---------- main process: account-tied settings are dropped, app prefs kept ----------
const before = {
  startAtLogin: true,
  backgroundSync: false,
  aiAccess: true,
  mcpSpaces: { ['a'.repeat(64)]: 'write' },
  mcpToken: 'encrypted-token',
  aiWriting: { enabled: true, keys: { openai: 'encrypted' } },
  prefs: { theme: 'dark' }
}
const after = settingsAfterErase(before)
assert.equal(after.aiAccess, false)
assert.deepEqual(after.mcpSpaces, {})
assert.equal(after.mcpToken, '')
assert.equal(after.aiWriting, undefined, 'AI writing settings and keys are removed')
assert.equal(after.startAtLogin, true, 'start at login is an app preference and stays')
assert.equal(after.backgroundSync, false, 'background sync stays')
assert.deepEqual(after.prefs, { theme: 'dark' }, 'theme and other prefs stay')
assert.equal(before.mcpToken, 'encrypted-token', 'the input is not mutated')

console.log('logout tests passed')
