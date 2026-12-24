// Log out of this device: dialog steps and the
// main-process settings cleanup.
//   cd apps/desktop && npm test
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import * as logout from '@peernotes/shared/logout'
import { canErase, ERASE_WORD, logoutParams, stepAfter, stopSyncingParams } from '@peernotes/shared/logout'

import { spaceAccessMessage } from '@peernotes/shared/space-access'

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

assert.deepEqual(stepAfter({ erased: false, removalDelivered: false, deviceRemoved: true }), { kind: 'removed' })
assert.deepEqual(logoutParams({ kind: 'removed' }), { force: true })
function loadComponent(file, mocks) {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true }
  }).outputText
  const exports = {}
  new Function('require', 'exports', compiled)((name) => mocks[name] ?? {}, exports)
  return exports
}

const react = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  useState: (value) => [typeof value === 'object' ? { kind: 'removed' } : value, () => {}]
}
const calls = []
const { LogoutDialog } = loadComponent('../src/screens/account/LogoutDialog.tsx', {
  react,
  '../../api': { call: async (...args) => calls.push(args) },
  '@peernotes/shared/logout': logout
})
const dialog = LogoutDialog({ onClose() {} })
assert.match(dialog.children[0].children[0].children[0], /This device was removed.*hasn’t synced will be lost/)
const [close, erase] = dialog.children.at(-1).children
assert.deepEqual([close.children[0], erase.children[0]], ['Close', 'Erase this device'])
erase.props.onClick()
assert.deepEqual(calls, [['account.logout', { force: true }]])

const { EditorPane } = loadComponent('../src/shell/EditorPane.tsx', {
  react,
  '../command-icons': { commandIcon: () => '' },
  '../settings-runtime': { useSetting: () => [false] },
  '@peernotes/shared/space-access': { spaceAccessMessage }
})
const banner = (access) =>
  EditorPane({ hasSpace: true, note: null, writable: access === 'edit', access }).children.find(
    (child) => child?.props?.role === 'status'
  )?.children[0]
assert.match(banner('waiting'), /Waiting for approval/)
assert.match(banner('viewer'), /Ask an admin/)
assert.match(banner('removed'), /then link it again.*hasn’t synced will be lost/)
assert.equal(banner('person-removed'), 'You no longer have access to this space.')
assert.equal(banner('edit'), undefined)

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
  mcpClients: { Claude: { key: 'encrypted' } },
  aiWriting: { enabled: true, keys: { openai: 'encrypted' } },
  prefs: { theme: 'dark' }
}
const after = settingsAfterErase(before)
assert.equal(after.aiAccess, false)
assert.deepEqual(after.mcpSpaces, {})
assert.deepEqual(after.mcpClients, {})
assert.equal(after.mcpToken, '')
assert.equal(after.aiWriting, undefined, 'AI writing settings and keys are removed')
assert.equal(after.startAtLogin, true, 'start at login is an app preference and stays')
assert.equal(after.backgroundSync, false, 'background sync stays')
assert.deepEqual(after.prefs, { theme: 'dark' }, 'theme and other prefs stay')
assert.equal(before.mcpToken, 'encrypted-token', 'the input is not mutated')

console.log('logout tests passed')
