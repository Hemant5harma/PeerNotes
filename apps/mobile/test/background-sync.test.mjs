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
import { compile, component, find, flush, read } from './component-harness.mjs'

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

function startApp(files, { start = async () => {}, previouslyDenied = false, version = 35 } = {}) {
  const events = {}
  const nativeCalls = []
  const alarms = new Map()
  const permissions = []
  const appState = {
    currentState: 'active',
    addEventListener: (_, handle) => (events.appState = handle)
  }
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
    'react-native': {
      AppState: appState,
      Platform: { OS: 'android', Version: version },
      PermissionsAndroid: { PERMISSIONS: { POST_NOTIFICATIONS: 'android.permission.POST_NOTIFICATIONS' } },
      TurboModuleRegistry: { get: () => ({ shouldShowRequestPermissionRationale: async () => previouslyDenied }) }
    },
    '@notifee/react-native': {
      AlarmType: { SET_AND_ALLOW_WHILE_IDLE: 1 },
      AndroidForegroundServiceType: {},
      AndroidImportance: {},
      AuthorizationStatus: { DENIED: 0, AUTHORIZED: 1 },
      EventType: { ACTION_PRESS: pause.type, DELIVERED: 3 },
      TriggerType: { TIMESTAMP: 0 },
      onBackgroundEvent: (handle) => (events.background = handle),
      onForegroundEvent: (handle) => (events.foreground = handle),
      registerForegroundService: (run) => (runner = run),
      getNotificationSettings: async () => ({ authorizationStatus: 0 }),
      requestPermission: async () => permissions.push('prompt'),
      createChannel: async () => {},
      displayNotification: async () => {
        nativeCalls.push('start')
        await start()
        void runner()
      },
      stopForegroundService: async () => nativeCalls.push('stop'),
      createTriggerNotification: async (notification, trigger) =>
        alarms.set(notification.id, { notification, trigger }),
      cancelNotification: async (id) => alarms.delete(id)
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
  const moveTo = async (state) => {
    appState.currentState = state
    events.appState?.(state)
    await flush()
  }
  return {
    settings,
    foreground,
    events,
    nativeCalls,
    alarms,
    permissions,
    moveTo,
    beforeWrite: (fn) => (beforeWrite = fn)
  }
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
const restId = 'peernotes-sync-rest'
legacy.alarms.set(restId, {})
await Promise.all([legacy.settings.initializeSettings(), legacy.foreground.initBackgroundSync()])
assert.equal(legacy.settings.getSetting(key), true)
assert.deepEqual(legacy.nativeCalls, ['start'], 'Settings and app startup start the service once')
assert.deepEqual(legacyFiles.get(serviceFile), { enabled: true })
assert.deepEqual(legacy.permissions, [], 'startup never asks for notification permission')
assert.equal(legacy.alarms.size, 0, 'startup cancels rest alarms left by an earlier process')

const restWrites = []
legacy.beforeWrite((uri) => restWrites.push(uri))
const originalNow = Date.now
let now = Date.UTC(2026, 0, 1)
Date.now = () => now
try {
  await legacy.moveTo('background')
  const first = legacy.alarms.get(restId)
  assert.ok(first, 'backgrounding schedules a rest')
  assert.deepEqual(first.trigger, { type: 0, timestamp: now + 5.5 * 60 * 60 * 1000, alarmManager: { type: 1 } })
  await legacy.moveTo('active')
  assert.equal(legacy.alarms.has(restId), false, 'opening the app cancels the pending rest')
  now += 60_000
  await legacy.moveTo('background')
  now = first.trigger.timestamp
  await legacy.events.background({ type: 3, detail: { notification: first.notification } })
  assert.equal(legacy.foreground.isBackgroundSyncEnabled(), true, 'a cancelled alarm cannot stop a newer session')
  now = legacy.alarms.get(restId).trigger.timestamp
  const notification = legacy.alarms.get(restId).notification
  const states = []
  legacy.foreground.onBackgroundSyncEnabledChanged((enabled) => states.push(enabled))
  await legacy.events.background({ type: 3, detail: { notification } })
  assert.deepEqual(legacy.nativeCalls, ['start', 'stop'])
  assert.deepEqual(states, [false], 'rest notifies the engine lifecycle')
  assert.equal(legacy.settings.getSetting(key), true)
  assert.deepEqual(restWrites, [], 'rest does not write preferences')
  await legacy.moveTo('active')
  assert.deepEqual(legacy.nativeCalls, ['start', 'stop', 'start'])
  assert.deepEqual(states, [false, true])
  assert.equal(legacy.alarms.has(restId), false)
  await legacy.moveTo('background')
  now = legacy.alarms.get(restId).trigger.timestamp
  await legacy.moveTo('active')
  assert.equal(
    legacy.nativeCalls.at(-1),
    'start',
    'reopening refreshes the service even if the deadline event was delayed'
  )
  assert.equal(legacy.nativeCalls.filter((call) => call === 'start').length, 3)
} finally {
  Date.now = originalNow
}

const olderAndroid = startApp(new Map(), { version: 34 })
assert.equal(await olderAndroid.foreground.initBackgroundSync(), true)
await olderAndroid.moveTo('background')
assert.equal(olderAndroid.alarms.size, 0, 'Android 14 does not have the data sync deadline')

const failedFiles = new Map([[serviceFile, { enabled: true }]])
let refused = true
const failed = startApp(failedFiles, {
  start: async () => {
    if (refused) throw new Error('ForegroundServiceStartNotAllowedException')
  }
})
const failedWrites = []
failed.beforeWrite((uri) => failedWrites.push(uri))
assert.equal(await failed.foreground.initBackgroundSync(), false)
assert.equal(failed.settings.getSetting(key), true, 'a failed start preserves the switch')
assert.deepEqual(failedWrites, [], 'a failed startup does not save a new preference')
refused = false
await failed.moveTo('background')
await failed.moveTo('active')
assert.equal(failed.foreground.isBackgroundSyncEnabled(), true, 'opening the app retries a failed start')
await failed.settings.setSetting(key, false)
assert.deepEqual(failedFiles.get(serviceFile), { enabled: false })
await failed.moveTo('background')
await failed.moveTo('active')
assert.deepEqual(failed.nativeCalls, ['start', 'start', 'stop'], 'an explicit off survives reopening the app')

let startBegan
const waitingForStart = new Promise((resolve) => (startBegan = resolve))
let finishStart
const startingFiles = new Map([[settingsFile, { 'appearance.mobileTextSize': 20 }]])
const starting = startApp(startingFiles, {
  start: () => {
    startBegan()
    return new Promise((resolve) => (finishStart = resolve))
  }
})
let started = false
const initialStart = starting.foreground.initBackgroundSync().then(() => (started = true))
let settingsReady = false
const ready = starting.settings.initializeSettings().then(() => (settingsReady = true))
await waitingForStart
await flush()
assert.equal(settingsReady, true, 'settings finish loading while the service start is pending')
assert.equal(started, false, 'initBackgroundSync still waits for the start attempt')
assert.equal(starting.settings.getSetting('appearance.mobileTextSize'), 20)
assert.deepEqual(starting.permissions, [])
const off = starting.settings.setSetting(key, false)
await flush()
assert.deepEqual(
  startingFiles.get(serviceFile),
  { enabled: false },
  'the off choice saves while the service is still starting'
)
finishStart()
await Promise.all([ready, initialStart, off])
assert.equal(starting.settings.getSetting(key), false, 'a late start cannot overwrite a newer off choice')
assert.equal(starting.foreground.isBackgroundSyncEnabled(), false)
assert.deepEqual(startingFiles.get(serviceFile), { enabled: false })

const permissionFiles = new Map([[serviceFile, { enabled: false }]])
const permission = startApp(permissionFiles)
await permission.settings.setSetting(key, true)
await flush()
assert.deepEqual(permission.permissions, ['prompt'], 'turning the setting on asks once')
const again = startApp(permissionFiles)
await again.foreground.requestSyncNotificationPermission()
assert.deepEqual(again.permissions, [], 'a previous request is remembered across launches')
const denied = startApp(new Map(), { previouslyDenied: true })
await denied.foreground.requestSyncNotificationPermission()
assert.deepEqual(denied.permissions, [], 'a denial from an older app version is respected')

const linkSteps = []
let finishReset
const screenMocks = {
  'react-native': { Platform: { OS: 'android' }, StyleSheet: { create: (styles) => styles } },
  '../account/ui': { Button: 'Button' },
  '../foreground': {
    requestSyncNotificationPermission: () => {
      linkSteps.push('permission')
      return new Promise(() => {})
    }
  },
  '../labels': { userMessage: (error) => error.message },
  '../nav': {
    useNav: () => ({
      reset: (screen) => {
        linkSteps.push(screen)
        return new Promise((resolve) => (finishReset = resolve))
      }
    }),
    useBackHandler: () => {}
  },
  '../theme': { useTheme: () => ({ colors: {} }) }
}

let linkEnded
const linkScreen = component('../src/screens/LinkDevice.tsx', {
  ...screenMocks,
  'react-native-qrcode-svg': {},
  'expo-clipboard': {},
  'lucide-react-native': {},
  '../api': { call: async () => ({ linkId: 'link', code: '12345678', expires: Date.now() + 60_000 }) },
  '../hooks/useBackendEvent': { useBackendEvent: (_, handle) => (linkEnded = handle) },
  '../qr': { LINK_QR_PREFIX: '' }
})
linkScreen.render()
linkScreen.effects()
await flush()
linkEnded({ linkId: 'unrelated', reason: 'used' })
await flush()
assert.deepEqual(linkSteps, [])
linkEnded({ linkId: 'link', reason: 'used' })
await flush()
assert.deepEqual(linkSteps.splice(0), ['permission'], 'the existing phone asks after a successful link')

let joinSucceeded = false
const joinScreen = component('../src/screens/Join.tsx', {
  ...screenMocks,
  '../account': { defaultDeviceName: () => 'Phone', formatCodeInput: (code) => code, markOnboarded: async () => {} },
  '../api': {
    call: async () => {
      if (!joinSucceeded) throw new Error('Could not link')
    }
  },
  '../hooks/useBackendEvent': { useBackendEvent: () => {} }
})
find(joinScreen.render(), (node) => node.props.accessibilityLabel === '8-digit code').props.onChangeText('12345678')
const join = () => find(joinScreen.render(), (node) => node.props.label === 'Add this device').props.onPress()
join()
await flush()
assert.deepEqual(linkSteps, [], 'the new phone does not ask after a failed link')
joinSucceeded = true
join()
await flush()
assert.deepEqual(linkSteps, ['home'], 'the permission request waits for navigation to finish')
finishReset()
await flush()
assert.deepEqual(linkSteps, ['home', 'permission'], 'the new phone navigates home before asking')

const plugin = { exports: null }
const manifest = { manifest: { $: {}, application: [{ $: {} }] } }
const gradle = { contents: '' }
new Function('require', 'module', read('../plugins/with-notifee-fgs.js'))(
  () => ({
    withAndroidManifest: (_, mod) => mod({ modResults: manifest }),
    withAppBuildGradle: (_, mod) => mod({ modResults: gradle })
  }),
  plugin
)
plugin.exports({})
assert.match(
  gradle.contents,
  /visitMethod\(op\.ACC_PUBLIC, 'onTimeout', '\(II\)V'/,
  'the Android build adds the timeout guard'
)

console.log('background-sync.test: ok')
