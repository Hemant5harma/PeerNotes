import assert from 'node:assert/strict'
import { component, find, nodes, text, flush, read, compile } from './component-harness.mjs'

function load(file, mocks = {}, globals = {}) {
  const exports = {}
  const names = Object.keys(globals)
  new Function('require', 'exports', ...names, compile(read(file)))(
    (name) => {
      assert.ok(name in mocks, `Missing mock ${name}`)
      return mocks[name]
    },
    exports,
    ...Object.values(globals)
  )
  return exports
}
const version = load('../src/updates/version.ts')
const { createUpdateStore, nativeFilePath, CHECK_PERIOD } = load('../src/updates/store.ts', { './version': version })
const config = JSON.parse(read('../app.json')).expo
assert.ok(config.android.permissions.includes('REQUEST_INSTALL_PACKAGES'))
assert.equal(config.extra.updater, true)
{
  let reads = 0
  let resolveRead
  const writes = []
  const settings = load('../src/settings.tsx', {
    react: { createContext: () => ({}) },
    'expo-file-system/legacy': {
      documentDirectory: 'file:///data/app/',
      readAsStringAsync: () => {
        reads++
        return new Promise((resolve) => {
          resolveRead = resolve
        })
      },
      writeAsStringAsync: async (_uri, value) => {
        writes.push(JSON.parse(value))
      }
    },
    '@peernotes/shared/settings': { defaultSettings: () => ({}), settingsSchema: {}, settingsFor: () => [] },
    '@peernotes/shared/palette': {},
    './foreground': {}
  })
  const first = settings.initializeSettings()
  const second = settings.initializeSettings()
  assert.equal(reads, 1)
  resolveRead('{"updates.autoCheck":false}')
  await Promise.all([first, second])
  await settings.setSetting('updates.lastCheck', 1234)
  assert.equal(settings.getSetting('updates.autoCheck', true), false)
  assert.deepEqual(writes.at(-1), { 'updates.autoCheck': false, 'updates.lastCheck': 1234 })
}
for (const [a, b, expected] of [
  ['0.1.0', '0.9.0', -1],
  ['1.2.3', '1.2.3', 0],
  ['1.2.3-beta.2', '1.2.3', -1],
  ['1.2.3-beta.10', '1.2.3-beta.2', 1],
  ['0.9.0-beta.2', '0.8.1', 1],
  ['2.0.0', '1.99.99', 1]
])
  assert.equal(version.compareVersions(a, b), expected)
for (const bad of ['01.2.3', '1.2', 'v1.2.3', '1.2.3-rc.1', '1.2.3-beta.01', '9007199254740992.0.0']) {
  assert.throws(() => version.compareVersions(bad, '1.0.0'))
}
assert.equal(nativeFilePath('file:///data/user/0/app/cache/a%20b.apk'), '/data/user/0/app/cache/a b.apk')
assert.throws(() => nativeFilePath('content://cache/apk'))

const releases = 'https://github.com/Hemant5harma/PeerNotes/releases/'
function fixture(options = {}) {
  const calls = []
  const prefs = { ...options.prefs }
  let wifi = options.wifi ?? true
  const feed = {
    v: 1,
    channel: 'stable',
    version: '0.9.0',
    artifacts: [{ platform: 'android-apk', url: releases + 'download/v0.9.0/PeerNotes-0.9.0.apk' }],
    ...options.feed
  }
  const deps = {
    enabled: true,
    version: '0.1.0',
    initialize: async () => {
      calls.push(['initialize'])
    },
    get: (key, fallback) => prefs[key] ?? fallback,
    set: async (key, value) => {
      prefs[key] = value
    },
    now: () => 1234,
    fetchText: async (url) => {
      calls.push(['fetch', url])
      return url.endsWith('.sig') ? 'a'.repeat(128) : JSON.stringify(feed)
    },
    canDownload: async () => wifi || prefs['updates.mobileData'] === true,
    download: async (url, filename, progress) => {
      calls.push(['download', url, filename])
      progress(42)
      return 'file:///data/user/0/app/cache/PeerNotes-0.9.0.apk'
    },
    verifyFeed: async () => {
      if (options.unverifiedFeed) throw new Error('UPDATE_UNVERIFIED')
    },
    verify: async (params) => {
      calls.push(['verify', params])
      if (options.unverified) throw new Error('UPDATE_UNVERIFIED')
      return { verified: true }
    },
    listDownloads: async () => [],
    remove: async (uri) => {
      calls.push(['remove', uri])
    },
    install: async (uri) => {
      calls.push(['install', uri])
    },
    ...options.deps
  }
  const store = createUpdateStore(deps)
  return {
    store,
    deps,
    calls,
    prefs,
    feed,
    wifi: (value) => {
      wifi = value
    }
  }
}
{
  const { store, calls } = fixture()
  const states = []
  const off = store.subscribe(() => states.push(store.getSnapshot().status))
  await store.check()
  assert.deepEqual(
    states.filter((s) => s.state === 'downloading').map((s) => s.percent),
    [0, 42]
  )
  assert.equal(store.getSnapshot().status.state, 'ready')
  const verify = calls.find(([method]) => method === 'verify')[1]
  assert.equal(verify.path, '/data/user/0/app/cache/PeerNotes-0.9.0.apk')
  assert.equal(verify.platform, 'android-apk')
  assert.equal(verify.sig.length, 128)
  assert.equal(JSON.parse(verify.manifest).version, '0.9.0')
  await store.install()
  assert.ok(calls.find(([method]) => method === 'install'))
  store.dismiss()
  assert.equal(store.getSnapshot().dismissed, true)
  assert.equal(fixture().store.getSnapshot().dismissed, false)
  assert.equal(store.getSnapshot().lastCheck, 1234)
  off()
}
{
  const { store, calls } = fixture({ unverified: true })
  await store.check()
  assert.deepEqual(store.getSnapshot().status, { state: 'failed', reason: 'unverified' })
  assert.ok(calls.find(([method]) => method === 'remove'))
  await store.install()
  assert.equal(calls.filter(([method]) => method === 'install').length, 0)
}
{
  const { store, calls } = fixture({ deps: { enabled: false } })
  await store.check(true)
  await store.check()
  await store.load()
  await store.download()
  await store.install()
  assert.deepEqual(calls, [])
}
{
  const { store, calls } = fixture({ prefs: { 'updates.autoCheck': false } })
  await store.check(true)
  assert.equal(calls.filter(([method]) => method === 'fetch').length, 0)
  await store.check()
  assert.equal(calls.filter(([method]) => method === 'fetch').length, 2)
}
{
  const { store, calls, wifi } = fixture({ wifi: false })
  await store.check()
  assert.equal(store.getSnapshot().available.version, '0.9.0')
  await store.download()
  assert.equal(calls.filter(([method]) => method === 'download').length, 0)
  wifi(true)
  await store.download()
  assert.equal(store.getSnapshot().status.state, 'ready')
}
{
  const { store } = fixture({ wifi: false, prefs: { 'updates.mobileData': true } })
  await store.check()
  assert.equal(store.getSnapshot().status.state, 'ready')
}
{
  const { store, calls } = fixture({ deps: { version: '0.9.0-beta.2' }, feed: { version: '0.8.1' } })
  await store.check()
  assert.equal(store.getSnapshot().status.state, 'up-to-date')
  assert.equal(calls.filter(([method]) => method === 'download').length, 0)
}
{
  const { store, calls } = fixture({ prefs: { 'updates.channel': 'beta' }, feed: { channel: 'beta' } })
  await store.check()
  assert.ok(calls.find(([method, url]) => method === 'fetch' && url.endsWith('/feed/beta.json')))
}
{
  // Verified feed history is recorded even when the network policy prevents an APK download.
  const first = fixture({ wifi: false })
  await first.store.check()
  assert.equal(first.prefs['updates.seenStable'], '0.9.0', 'verified feeds are remembered without an APK download')
  assert.equal(
    first.calls.some(([method]) => method === 'download'),
    false
  )
  const replay = fixture({ prefs: first.prefs, deps: { version: '0.9.0' }, feed: { version: '0.8.0' } })
  await replay.store.check()
  assert.deepEqual(replay.store.getSnapshot().status, { state: 'failed', reason: 'stale' })
  assert.equal(replay.calls.filter(([method]) => method === 'download').length, 0)
  const unverified = fixture({ unverifiedFeed: true, prefs: first.prefs, feed: { version: '9.0.0' } })
  await unverified.store.check()
  assert.deepEqual(unverified.store.getSnapshot().status, { state: 'failed', reason: 'unverified' })
  assert.equal(
    unverified.prefs['updates.seenStable'],
    '0.9.0',
    'an unverified feed cannot raise the remembered version'
  )
  const leftBeta = fixture({
    prefs: { 'updates.seenBeta': '1.0.0-beta.1' },
    deps: { version: '1.0.0-beta.1' },
    feed: { version: '0.9.0' }
  })
  await leftBeta.store.check()
  assert.equal(leftBeta.store.getSnapshot().status.state, 'up-to-date', 'leaving Beta is not a rollback')
  const mirrored = fixture({ prefs: { 'updates.channel': 'beta' }, deps: { version: '0.9.0' } })
  await mirrored.store.check()
  assert.equal(mirrored.store.getSnapshot().status.state, 'up-to-date', 'Beta may mirror a stable release')
  assert.equal(mirrored.prefs['updates.seenBeta'], '0.9.0')
}
{
  // Start-up deletes cached update APKs for the installed or an older version.
  const cache = 'file:///data/user/0/app/cache/'
  const names = [
    'PeerNotes-0.8.0.apk',
    'PeerNotes-0.9.0.apk',
    'PeerNotes-1.0.0.apk',
    'PeerNotes-x.apk',
    'peernotes-image-1.jpg'
  ]
  const { store, calls } = fixture({
    deps: { version: '0.9.0', listDownloads: async () => names.map((name) => cache + name) }
  })
  await store.load()
  assert.deepEqual(
    calls.filter(([method]) => method === 'remove').map(([, uri]) => uri),
    [cache + 'PeerNotes-0.8.0.apk', cache + 'PeerNotes-0.9.0.apk']
  )
}
for (const url of ['https://evil.example/update.apk', releases + 'download/v0.9.0/../../evil.apk?redirect=1']) {
  const { store, calls } = fixture({ feed: { artifacts: [{ platform: 'android-apk', url }] } })
  await store.check()
  assert.equal(store.getSnapshot().status.state, 'failed')
  assert.equal(calls.filter(([method]) => method === 'download').length, 0)
}

const theme = { colors: new Proxy({}, { get: () => 'theme-color' }), elevation: { raised: {}, overlay: {} } }
const native = {
  View: 'View',
  Text: 'Text',
  TouchableOpacity: 'TouchableOpacity',
  Switch: 'Switch',
  StyleSheet: { create: (styles) => styles, hairlineWidth: 1 }
}
const button = (tree, label) =>
  find(tree, (node) => node.type === 'TouchableOpacity' && node.props.accessibilityLabel === label)
{
  let snapshot = { enabled: true, dismissed: false, status: { state: 'idle' } }
  const calls = []
  const card = component('../src/updates/UpdateCard.tsx', {
    'react-native': {
      ...native,
      Linking: {
        openURL: async (url) => {
          calls.push(url)
        }
      }
    },
    '../theme': { useTheme: () => theme },
    './index': {
      useUpdates: () => snapshot,
      updates: {
        install: async () => calls.push('install'),
        dismiss: () => {
          snapshot.dismissed = true
        }
      }
    }
  })
  for (const state of ['idle', 'checking', 'downloading', 'failed', 'up-to-date']) {
    snapshot.status = { state, percent: 10 }
    assert.equal(card.render(), null)
  }
  snapshot.status = { state: 'ready', version: '0.9.0', notesUrl: releases + 'tag/v0.9.0' }
  let tree = card.render()
  assert.ok(text(tree).includes('Update ready — version 0.9.0'))
  button(tree, 'Install update').props.onPress()
  button(tree, "What's new").props.onPress()
  await flush()
  assert.deepEqual(calls, ['install', releases + 'tag/v0.9.0'])
  button(tree, 'Remind me next app start').props.onPress()
  assert.equal(card.render(), null)
  snapshot.dismissed = false
  snapshot.enabled = false
  tree = card.render()
  assert.equal(tree, null)
}
{
  const prefs = {}
  const writes = []
  let snapshot = { enabled: true, status: { state: 'up-to-date' }, available: null, lastCheck: null }
  const settings = component('../src/updates/UpdatesSection.tsx', {
    'react-native': native,
    '../theme': { useTheme: () => theme },
    '../settings': {
      useSetting: (key, fallback) => [
        prefs[key] ?? fallback,
        async (value) => {
          prefs[key] = value
          writes.push([key, value])
        }
      ]
    },
    './index': {
      installedVersion: '0.1.0',
      useUpdates: () => snapshot,
      updateResult: () => "You're up to date",
      updates: { check: async () => writes.push(['check']) }
    }
  })
  let tree = settings.render()
  assert.ok(text(tree).includes('Installed version: 0.1.0'))
  assert.ok(text(tree).includes('Beta gets new versions earlier, with less testing.'))
  assert.ok(text(tree).includes('Last checked: Never'))
  button(tree, 'Beta').props.onPress()
  find(
    tree,
    (node) => node.type === 'Switch' && node.props.accessibilityLabel === 'Check for updates automatically'
  ).props.onValueChange(false)
  find(
    tree,
    (node) => node.type === 'Switch' && node.props.accessibilityLabel === 'Download over mobile data'
  ).props.onValueChange(true)
  button(tree, 'Check for updates').props.onPress()
  await flush()
  assert.deepEqual(writes, [
    ['updates.channel', 'beta'],
    ['updates.autoCheck', false],
    ['updates.mobileData', true],
    ['check']
  ])
  tree = settings.render()
  assert.equal(button(tree, 'Beta').props.accessibilityState.selected, true)
  assert.equal(
    find(tree, (node) => node.type === 'Switch' && node.props.accessibilityLabel === 'Check for updates automatically')
      .props.value,
    false
  )
  assert.equal(settings.render({ query: 'unrelated' }), null)
  assert.ok(text(settings.render({ query: 'check for updates' })).includes('Updates'))
  snapshot = { ...snapshot, enabled: false }
  assert.ok(text(settings.render()).includes('Updates are managed by your app store.'))
  assert.ok(!nodes(settings.render()).some((node) => node.props?.accessibilityLabel === 'Check for updates'))
}

// Execute the real native adapter against the installed Expo API shapes.
function runtime(extra = {}, request) {
  const calls = []
  const alerts = []
  const timers = []
  const networkListeners = new Set()
  const settingListeners = new Map()
  const prefs = {}
  let state = { type: 'wifi', isConnected: true, isInternetReachable: true }
  let captured
  let appStateChanged
  const appState = {
    currentState: 'active',
    addEventListener: (_name, cb) => {
      appStateChanged = cb
      return { remove() {} }
    }
  }
  let finishDownload
  const fs = {
    cacheDirectory: 'file:///data/user/0/app/cache/',
    createDownloadResumable: (url, uri, options, progress) => {
      calls.push(['download', url, uri, options])
      return {
        downloadAsync: async () => {
          progress({ totalBytesExpectedToWrite: 100, totalBytesWritten: 50 })
          return await new Promise((resolve) => {
            finishDownload = () => resolve({ uri, status: 200 })
          })
        },
        cancelAsync: async () => {
          calls.push(['cancel'])
          finishDownload?.()
        }
      }
    },
    writeAsStringAsync: async (uri, value) => calls.push(['write', uri, value]),
    deleteAsync: async (uri) => calls.push(['delete', uri]),
    readDirectoryAsync: async () => ['PeerNotes-0.1.0.apk'],
    getContentUriAsync: async (uri) => {
      calls.push(['contentUri', uri])
      return 'content://app/cache/update.apk'
    }
  }
  const mocks = {
    react: { useEffect: () => {}, useState: () => {} },
    'react-native': {
      Platform: { OS: 'android' },
      AppState: appState,
      Alert: { alert: (...args) => alerts.push(args) }
    },
    'expo-constants': { expoConfig: { version: '0.1.0', extra } },
    '@react-native-community/netinfo': {
      fetch: async () => state,
      addEventListener: (cb) => {
        networkListeners.add(cb)
        return () => networkListeners.delete(cb)
      }
    },
    'expo-file-system/legacy': fs,
    'expo-intent-launcher': {
      startActivityAsync: async (...args) => {
        calls.push(['intent', ...args])
        return {}
      }
    },
    '../api': {
      call: async (...args) => {
        calls.push(['rpc', ...args])
        return { verified: true }
      }
    },
    '../settings': {
      initializeSettings: async () => {},
      getSetting: (key, fallback) => prefs[key] ?? fallback,
      setSetting: async (key, value) => {
        prefs[key] = value
      },
      watchSetting: (key, cb) => {
        settingListeners.set(key, cb)
        return () => settingListeners.delete(key)
      }
    },
    './store': {
      createUpdateStore: (deps) => {
        captured = deps
        return createUpdateStore(deps)
      },
      nativeFilePath,
      CHECK_PERIOD
    },
    '../labels': { errorMessages: { UPDATE_UNVERIFIED: 'The update could not be verified' } }
  }
  const globals = {
    setTimeout: (cb, ms) => {
      timers.push({ cb, ms })
      return timers.length
    },
    clearTimeout: () => {},
    fetch:
      request ??
      (async (url, options) => {
        calls.push(['fetch', url, options])
        return { ok: true, text: async () => 'feed' }
      })
  }
  const exports = load('../src/updates/index.ts', mocks, globals)
  return {
    exports,
    deps: captured,
    calls,
    alerts,
    timers,
    mocks,
    prefs,
    network: (next) => {
      state = next
      for (const cb of networkListeners) cb(next)
    },
    finishDownload: () => finishDownload(),
    appState,
    appStateChanged: (value) => appStateChanged(value)
  }
}
{
  const r = runtime()
  await r.deps.fetchText(releases + 'download/feed/stable.json')
  const request = r.calls.find(([method]) => method === 'fetch')
  assert.equal(request[2].headers['User-Agent'], 'PeerNotes/0.1.0')
  assert.equal(request[2].credentials, 'omit')
  assert.equal(r.timers[0].ms, 30000)
  assert.deepEqual(await r.deps.listDownloads(), ['file:///data/user/0/app/cache/PeerNotes-0.1.0.apk'])
  const manifest = '{"v":1}'
  const sig = 'a'.repeat(128)
  const manifestPath = '/data/user/0/app/cache/PeerNotes-update-manifest.json'
  await r.deps.verifyFeed(manifest, sig)
  assert.deepEqual(r.calls.slice(-3), [
    ['write', 'file://' + manifestPath, manifest],
    ['rpc', 'updates.verifyFile', { path: manifestPath, manifest, sig, platform: 'manifest-json' }],
    ['delete', 'file://' + manifestPath]
  ])
  assert.equal(await r.deps.canDownload(), true)
  r.network({ type: 'cellular', isConnected: true })
  assert.equal(await r.deps.canDownload(), false)
  r.network({ type: 'unknown', isConnected: true })
  assert.equal(await r.deps.canDownload(), false)
  r.prefs['updates.mobileData'] = true
  assert.equal(await r.deps.canDownload(), true)
  r.network({ type: 'cellular', isConnected: false })
  assert.equal(await r.deps.canDownload(), false)
  r.prefs['updates.mobileData'] = false
  r.network({ type: 'wifi', isConnected: true })
  const download = r.deps.download('https://example.test/apk', 'update.apk', () => {})
  await flush()
  r.network({ type: 'cellular', isConnected: true })
  await assert.rejects(download)
  assert.ok(r.calls.find(([method]) => method === 'cancel'))
  assert.ok(r.calls.find(([method]) => method === 'delete'))
  await r.deps.install('file:///data/cache/update.apk')
  assert.equal(r.alerts[0][0], 'Allow PeerNotes to install updates')
  assert.equal(r.calls.filter(([method]) => method === 'intent').length, 0)
  r.alerts[0][2].find((action) => action.text === 'Open settings').onPress()
  await flush()
  const settingsIntent = r.calls.find(([method]) => method === 'intent')
  assert.equal(settingsIntent[1], 'android.settings.MANAGE_UNKNOWN_APP_SOURCES')
  assert.equal(settingsIntent[2].data, 'package:app.peernotes.mobile')
  await r.deps.install('file:///data/cache/update.apk')
  const installer = r.calls.filter(([method]) => method === 'intent')[1]
  assert.equal(installer[1], 'android.intent.action.VIEW')
  assert.deepEqual(installer[2], {
    data: 'content://app/cache/update.apk',
    flags: 1 | 0x10000000,
    type: 'application/vnd.android.package-archive'
  })
  assert.equal(r.exports.updateResult({ state: 'failed', reason: 'unverified' }), 'The update could not be verified')
}
{
  const r = runtime(
    {},
    (_url, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('Timed out')))
      })
  )
  const pending = r.deps.fetchText(releases + 'download/feed/stable.json')
  r.timers[0].cb()
  await assert.rejects(pending, /Timed out/)
}
{
  const r = runtime({ updater: false })
  await r.exports.updates.check()
  await r.exports.updates.check(true)
  await r.exports.updates.install()
  assert.deepEqual(r.calls, [])
}
{
  const r = runtime()
  const checks = []
  const timers = []
  const intervals = []
  r.mocks['./store'] = {
    CHECK_PERIOD,
    createUpdateStore: () => ({
      check: async (automatic) => checks.push(automatic),
      load: async () => {},
      getSnapshot: () => ({ status: { state: 'idle' } })
    })
  }
  const hook = component(
    '../src/updates/index.ts',
    {
      ...r.mocks,
      setTimeout: (cb, ms) => {
        timers.push({ cb, ms })
        return 1
      },
      setInterval: (cb, ms) => {
        intervals.push({ cb, ms })
        return 1
      }
    },
    'useUpdaterLifecycle'
  )
  hook.render(false)
  hook.effects()
  assert.equal(timers.length, 0)
  hook.render(true)
  const cleanup = hook.effects()
  assert.equal(checks.length, 0) // First screen renders before any request.
  assert.equal(timers[0].ms, 0)
  timers[0].cb()
  await flush()
  assert.deepEqual(checks, [true])
  assert.equal(intervals[0].ms, CHECK_PERIOD)
  r.appState.currentState = 'background'
  intervals[0].cb()
  await flush()
  assert.equal(checks.length, 1)
  const originalNow = Date.now
  const later = originalNow() + CHECK_PERIOD + 1000
  try {
    Date.now = () => later
    intervals[0].cb()
    await flush()
    assert.equal(checks.length, 1)
    r.appState.currentState = 'active'
    r.appStateChanged('active')
    await flush()
    assert.equal(checks.length, 2)
    intervals[0].cb()
    await flush()
    assert.equal(checks.length, 2) // No duplicate check on the same foreground tick.
  } finally {
    Date.now = originalNow
  }
  cleanup.forEach((fn) => fn())
}
{
  const actions = []
  let snapshot = { enabled: true, status: { state: 'idle' } }
  const action = component('../src/updates/UpdateRequired.tsx', {
    'react-native': native,
    '../theme': { useTheme: () => theme },
    '../nav': { useNav: () => ({ push: (route) => actions.push(route) }) },
    './index': {
      useUpdates: () => snapshot,
      updates: { install: async () => actions.push('install'), check: async () => actions.push('check') }
    }
  })
  button(action.render(), 'Update to keep syncing this space').props.onPress()
  await flush()
  assert.deepEqual(actions, ['settings', 'check'])
  snapshot = { enabled: true, status: { state: 'ready' } }
  button(action.render(), 'Update to keep syncing this space').props.onPress()
  await flush()
  assert.equal(actions.at(-1), 'install')
  snapshot.enabled = false
  button(action.render(), 'Update to keep syncing this space').props.onPress()
  await flush()
  assert.equal(actions.at(-1), 'settings')
}

// Live device versions and the existing Devices rows consume backend reports.
{
  let statuses = [{ spaceId: 'team', state: 'update-required' }]
  let event
  let tick
  const hook = component(
    '../src/updates/useSpaceUpdateRequired.ts',
    {
      'react-native': { AppState: { currentState: 'active' } },
      '../api': {
        call: async () => statuses,
        onEvent: (cb) => {
          event = cb
          return () => {}
        }
      },
      setInterval: (cb, ms) => {
        assert.equal(ms, 5000)
        tick = cb
        return 1
      }
    },
    'useSpaceUpdateRequired'
  )
  hook.render('team')
  const cleanup = hook.effects()
  await flush()
  assert.equal(hook.render('team'), true)
  statuses = [{ spaceId: 'team', state: 'syncing' }]
  event('space.changed')
  await flush()
  assert.equal(hook.render('team'), false)
  statuses = [{ spaceId: 'team', state: 'update-required' }]
  tick()
  await flush()
  assert.equal(hook.render('team'), true)
  hook.render('other')
  hook.effects()
  await flush()
  assert.equal(hook.render('other'), false)
  cleanup.forEach((fn) => fn())
}
{
  const events = {}
  let reports = [{ deviceId: 'remote', app: '0.1.0', outdated: true }]
  const hook = component(
    '../src/updates/useDeviceVersions.ts',
    {
      '../api': {
        call: async (method) => {
          assert.equal(method, 'devices.versions')
          return reports
        }
      },
      '../hooks/useBackendEvent': {
        useBackendEvent: (name, cb) => {
          events[name] = cb
        }
      }
    },
    'useDeviceVersions'
  )
  hook.render()
  hook.effects()
  await flush()
  assert.equal(hook.render()[0].app, '0.1.0')
  reports = [{ deviceId: 'remote', app: '0.9.0', outdated: false }]
  await events['versions.changed']()
  assert.equal(hook.render()[0].app, '0.9.0')
  const row = component(
    '../src/screens/Devices.tsx',
    {
      'react-native': native,
      'react-native-safe-area-context': {},
      'lucide-react-native': {},
      '../api': {},
      '../account': { unnamedLabel: () => 'Device', lastSeenText: () => 'Online' },
      '../account/ui': { Header: 'Header', Screen: 'Screen' },
      '../foreground': {},
      '../settings': {},
      '../labels': {},
      '../nav': {},
      '../theme': {},
      '../updates/useDeviceVersions': {},
      '@peernotes/shared/logout': {},
      '../components/DeviceKindIcon': { DeviceKindIcon: 'DeviceKindIcon' }
    },
    'DeviceRow',
    true
  )
  const props = { device: { name: 'Mac', deviceId: 'remote' }, theme, version: { app: '0.1.0', outdated: true } }
  assert.ok(text(row.render(props)).includes('Version 0.1.0 · Update needed'))
  assert.ok(!text(row.render({ ...props, version: undefined })).includes('Version '))
}

console.log(
  'updates.test: version, verification, network policy, store build, installer, lifecycle and UI regressions passed'
)
