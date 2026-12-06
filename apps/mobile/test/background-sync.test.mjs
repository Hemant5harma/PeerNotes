// Regression test for the background-sync toggle OFF bug.
//
// `foreground.ts` imports native modules that cannot run under Node, so the
// effective-state decision lives in `backgroundSyncDecision.ts` and is tested
// here. The original bug set `enabled = true` after stopping the service, so
// turning sync off persisted and returned "on"; the helper must return false
// whenever `on` is false.

import assert from 'node:assert/strict'
import { register } from 'node:module'
import { effectiveBackgroundSyncEnabled } from '../src/backgroundSyncDecision.ts'
import { compile, read } from './component-harness.mjs'

// Turning on follows whether the native service actually started.
assert.equal(effectiveBackgroundSyncEnabled(true, true), true)
assert.equal(effectiveBackgroundSyncEnabled(true, false), false)

// Turning off is always off, regardless of stop-service success.
assert.equal(effectiveBackgroundSyncEnabled(false, true), false)
assert.equal(effectiveBackgroundSyncEnabled(false, false), false)

register('../../../packages/shared/test/ts-extension-loader.mjs', import.meta.url)
const schema = await import('@peernotes/shared/settings')
const palette = await import('@peernotes/shared/palette')
const { normalizeUpdateChannel } = await import('../src/updates/store.ts')
const key = 'sync.backgroundSync'
const directory = 'file:///documents/'
const settingsFile = directory + 'settings.json'
const serviceFile = directory + 'background-sync.json'
const pause = { type: 1, detail: { pressAction: { id: 'pause' }, notification: { id: 'peernotes-sync' } } }

function startApp(files) {
  const events = {}
  const nativeCalls = []
  let runner
  let beforeWrite = async () => {}
  const filesystem = {
    documentDirectory: directory,
    readAsStringAsync: async (uri) => JSON.stringify(files.get(uri)),
    writeAsStringAsync: async (uri, value) => {
      await beforeWrite(uri, JSON.parse(value))
      files.set(uri, JSON.parse(value))
    }
  }
  const settings = {}
  const foreground = {}
  const load = (file, exports, mocks) =>
    new Function('require', 'exports', compile(read(file)))((id) => {
      assert.ok(id in mocks, `Missing mock ${id}`)
      return mocks[id]
    }, exports)
  load('../src/foreground.ts', foreground, {
    'react-native': { Platform: { OS: 'android' } },
    '@notifee/react-native': {
      AndroidForegroundServiceType: {},
      AndroidImportance: {},
      EventType: { ACTION_PRESS: pause.type },
      onBackgroundEvent: (handle) => (events.background = handle),
      onForegroundEvent: (handle) => (events.foreground = handle),
      registerForegroundService: (run) => (runner = run),
      requestPermission: async () => {},
      createChannel: async () => {},
      displayNotification: async () => {
        nativeCalls.push('start')
        void runner()
      },
      stopForegroundService: async () => nativeCalls.push('stop'),
      cancelNotification: async () => {}
    },
    'expo-file-system': { Paths: { document: { uri: directory } } },
    'expo-file-system/legacy': filesystem,
    './backgroundSyncDecision': { effectiveBackgroundSyncEnabled },
    './settings': settings
  })
  load('../src/settings.tsx', settings, {
    react: { createContext: () => ({}) },
    'expo-file-system/legacy': filesystem,
    '@peernotes/shared/settings': schema,
    '@peernotes/shared/palette': palette,
    './foreground': foreground,
    './updates/store': { normalizeUpdateChannel }
  })
  return { settings, foreground, events, nativeCalls, beforeWrite: (fn) => (beforeWrite = fn) }
}

// Upgrade with a stale enabled value in Settings and a previous notification Pause.
const files = new Map([
  [settingsFile, { [key]: true, 'editor.spellCheck': false }],
  [serviceFile, { enabled: false }]
])
const { settings, foreground, events, nativeCalls, beforeWrite } = startApp(files)
assert.equal(await foreground.initBackgroundSync(), false)
assert.equal(settings.getSetting(key), false)
assert.equal(nativeCalls.includes('start'), false)

const values = []
settings.watchSetting(key, (value) => values.push(value))
await settings.setSetting(key, true)
assert.deepEqual(files.get(serviceFile), { enabled: true })
assert.equal(foreground.isBackgroundSyncEnabled(), true)
await settings.setSetting('updates.autoCheck', false)
assert.equal(key in files.get(settingsFile), false, 'settings writes leave sync preference in the service file')
assert.equal(files.get(settingsFile)['editor.spellCheck'], false)

let allowWrite
const writeBlocked = new Promise((resolve) => (allowWrite = resolve))
let writing
const writeStarted = new Promise((resolve) => (writing = resolve))
beforeWrite(async (uri, value) => {
  assert.equal(uri, serviceFile)
  assert.deepEqual(value, { enabled: false })
  writing()
  await writeBlocked
})
let pauseFinished = false
const paused = events.background(pause).then(() => (pauseFinished = true))
await writeStarted
assert.equal(pauseFinished, false, 'the notification action waits for its preference write')
assert.deepEqual(files.get(serviceFile), { enabled: true })
allowWrite()
await paused
assert.deepEqual(files.get(serviceFile), { enabled: false })
assert.equal(settings.getSetting(key), false)
assert.equal(foreground.isBackgroundSyncEnabled(), false)
assert.deepEqual(values, [true, false])

beforeWrite(async () => {})
await settings.setSetting(key, true)
// Pause also waits for listeners, e.g. App.tsx suspending the sync engine.
let allowSuspend
const suspendBlocked = new Promise((resolve) => (allowSuspend = resolve))
const stopListening = foreground.onBackgroundSyncEnabledChanged((on) => (on ? undefined : suspendBlocked))
let suspendFinished = false
const pausedWithListener = events.background(pause).then(() => (suspendFinished = true))
await new Promise((resolve) => setTimeout(resolve, 20))
assert.equal(suspendFinished, false, 'Pause waits for the sync engine to suspend')
allowSuspend()
await pausedWithListener
stopListening()
await settings.setSetting(key, true)
await events.foreground(pause)
assert.equal(settings.getSetting(key), false)
assert.equal(foreground.isBackgroundSyncEnabled(), false)
assert.deepEqual(files.get(serviceFile), { enabled: false })

const relaunched = startApp(files)
await Promise.all([relaunched.settings.initializeSettings(), relaunched.foreground.initBackgroundSync()])
assert.equal(relaunched.settings.getSetting(key), false)
assert.equal(relaunched.nativeCalls.includes('start'), false)

const legacyFiles = new Map([[settingsFile, { [key]: true }]])
const legacy = startApp(legacyFiles)
await Promise.all([legacy.settings.initializeSettings(), legacy.foreground.initBackgroundSync()])
assert.equal(legacy.settings.getSetting(key), true)
assert.deepEqual(legacy.nativeCalls, ['start'], 'Settings and app startup start the service once')
assert.deepEqual(legacyFiles.get(serviceFile), { enabled: true })

console.log('background-sync.test: ok')
