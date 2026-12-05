// Cover the effective-state decision and exercise the service and Settings
// modules together with Android and filesystem stubs.

import assert from 'node:assert/strict'
import * as palette from '@peernotes/shared/palette'
import { z } from 'zod'
import { effectiveBackgroundSyncEnabled } from '../src/backgroundSyncDecision.ts'
import { compile, read } from './component-harness.mjs'

// Turning on follows whether the native service actually started.
assert.equal(effectiveBackgroundSyncEnabled(true, true), true)
assert.equal(effectiveBackgroundSyncEnabled(true, false), false)

// Turning off is always off, regardless of stop-service success.
assert.equal(effectiveBackgroundSyncEnabled(false, true), false)
assert.equal(effectiveBackgroundSyncEnabled(false, false), false)

function load(source, imports) {
  const exports = {}
  new Function('require', 'exports', source)((id) => {
    assert.ok(id in imports, `Missing mock ${id}`)
    return imports[id]
  }, exports)
  return exports
}

const key = 'sync.backgroundSync'
const tokens = load(compile(read('../../../packages/shared/src/tokens.ts')), { zod: { z }, './palette': palette })
const sharedSettings = load(compile(read('../../../packages/shared/src/settings.ts')), {
  zod: { z },
  './tokens': tokens
})
const settingsSource = compile(read('../src/settings.tsx'))
const foregroundSource = compile(read('../src/foreground.ts'))
const directory = 'file:///data/app/'

function launch(files) {
  let onBackgroundEvent
  let displayed = 0
  let runner
  const fileSystem = {
    documentDirectory: directory,
    async readAsStringAsync(uri) {
      if (!files.has(uri)) throw new Error('File does not exist')
      return files.get(uri)
    },
    async writeAsStringAsync(uri, contents) {
      files.set(uri, contents)
    }
  }
  const foreground = load(foregroundSource, {
    'react-native': { Platform: { OS: 'android' } },
    '@notifee/react-native': {
      __esModule: true,
      EventType: { ACTION_PRESS: 1 },
      AndroidImportance: { LOW: 1 },
      AndroidForegroundServiceType: { FOREGROUND_SERVICE_TYPE_DATA_SYNC: 1 },
      default: {
        registerForegroundService: (callback) => {
          runner = callback
        },
        requestPermission: async () => {},
        createChannel: async () => {},
        displayNotification: async () => {
          displayed++
          void runner()
        },
        stopForegroundService: async () => {},
        cancelNotification: async () => {},
        onForegroundEvent: () => {},
        onBackgroundEvent: (callback) => {
          onBackgroundEvent = callback
        }
      }
    },
    'expo-file-system': { Paths: { document: { uri: directory } } },
    'expo-file-system/legacy': fileSystem,
    './backgroundSyncDecision': { effectiveBackgroundSyncEnabled }
  })
  const settings = load(settingsSource, {
    react: { createContext: () => ({}) },
    'expo-file-system/legacy': fileSystem,
    '@peernotes/shared/settings': sharedSettings,
    '@peernotes/shared/palette': palette,
    './foreground': foreground
  })
  return {
    settings,
    foreground,
    notifications: () => displayed,
    pause: () =>
      onBackgroundEvent({
        type: 1,
        detail: { pressAction: { id: 'pause' }, notification: { id: 'peernotes-sync' } }
      })
  }
}

const firstRun = launch(new Map())
await firstRun.settings.initializeSettings()
assert.equal(firstRun.settings.getSetting(key), true, 'first run uses the enabled default')
assert.equal(firstRun.notifications(), 1)

const files = new Map([[directory + 'settings.json', JSON.stringify({ [key]: true })]])
const running = launch(files)
await running.settings.initializeSettings()
const changes = []
running.settings.watchSetting(key, (on) => changes.push(on))
await running.pause()
assert.equal(JSON.parse(files.get(directory + 'background-sync.json')).enabled, false)

const relaunched = launch(files)
await relaunched.settings.initializeSettings()
assert.equal(relaunched.settings.getSetting(key), false, 'Pause survives relaunch with an older enabled setting')
assert.equal(relaunched.foreground.isBackgroundSyncEnabled(), false)
assert.equal(relaunched.notifications(), 0, 'a paused service is not restarted')
assert.equal(running.settings.getSetting(key), false, 'the Settings switch reflects Pause immediately')
assert.deepEqual(changes, [false])

await relaunched.settings.setSetting(key, true)
assert.equal(relaunched.settings.getSetting(key), true)
assert.equal(relaunched.notifications(), 1)
assert.equal(JSON.parse(files.get(directory + 'background-sync.json')).enabled, true)

await relaunched.settings.setSetting(key, false)
assert.equal(relaunched.settings.getSetting(key), false)
assert.equal(JSON.parse(files.get(directory + 'background-sync.json')).enabled, false)

await relaunched.settings.setSetting('updates.autoCheck', false)
assert.ok(!(key in JSON.parse(files.get(directory + 'settings.json'))), 'settings writes omit the service preference')

console.log('background-sync.test: ok')
