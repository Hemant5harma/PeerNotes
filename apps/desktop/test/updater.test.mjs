import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { createUpdater, detectPlatform } = require('../main/updater.js')
const crypto = require('hypercore-crypto')
const { signManifest } = require('@peernotes/core/lib/updates')
const key = crypto.keyPair()
const payload = Buffer.from('verified update')
const deferred = () => {
  let resolve
  const promise = new Promise((r) => {
    resolve = r
  })
  return { promise, resolve }
}

function fixture(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peernotes-desktop-update-'))
  t.after(() => {
    assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep))
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const file = path.join(dir, 'update.exe')
  const bytes = Buffer.from(payload)
  if (options.corrupt) bytes[0] ^= 255
  fs.writeFileSync(file, bytes)
  const platform = options.platform === undefined ? 'win-x64-nsis' : options.platform
  const manifest = {
    v: 1,
    app: options.app || 'desktop',
    version: options.version || '0.9.0',
    channel: options.channel || 'stable',
    notes: 'https://github.com/Hemant5harma/PeerNotes/releases/tag/v0.9.0',
    minSchema: 3,
    artifacts: [
      {
        platform: platform || 'win-x64-nsis',
        file: 'update.exe',
        url: 'https://github.com/Hemant5harma/PeerNotes/releases/download/v0.9.0/update.exe',
        size: payload.length,
        sha256: createHash('sha256').update(payload).digest('hex')
      }
    ]
  }
  const requests = []
  const states = []
  const order = []
  const timers = []
  let downloads = 0
  let feeds = 0
  const fake = new EventEmitter()
  Object.assign(fake, {
    setFeedURL(feed) {
      feeds++
      assert.equal(feed.provider, 'generic')
      assert.ok(feed.url.endsWith('/v0.9.0/'))
    },
    async checkForUpdates() {
      downloads++
      assert.equal(fake.autoInstallOnAppQuit, false)
      assert.equal(fake.disableDifferentialDownload, true)
      return {
        downloadPromise: Promise.resolve().then(() => {
          fake.emit('download-progress', { percent: 52 })
          fake.emit('update-downloaded', { downloadedFile: file })
        })
      }
    },
    quitAndInstall(silent, restart) {
      assert.equal(fake.autoInstallOnAppQuit, true)
      order.push('install', silent, restart)
      if (options.cancel) fake.emit('error', new Error('Cancelled'))
    }
  })
  const prefs = options.prefs || {}
  const updater = createUpdater({
    app: { getVersion: () => options.installed || '0.1.0' },
    autoUpdater: fake,
    keys: [key.publicKey.toString('hex')],
    platform,
    prefs,
    packageSupport: options.packageSupport,
    fetch: async (url, init) => {
      requests.push({ url, init })
      if (options.hang)
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new Error('Timed out')))
        })
      if (options.offline) throw new Error('Offline')
      return {
        ok: true,
        text: async () =>
          url.endsWith('.sig')
            ? options.badSig
              ? '00'.repeat(64)
              : signManifest(manifest, key.secretKey)
            : JSON.stringify(manifest)
      }
    },
    cleanQuit: async (finish) => {
      order.push('flush', 'core.close', 'mcp.close')
      const ok = finish()
      if (!ok) order.push('reopen')
    },
    changed: (state) => states.push(state),
    now: () => 123456,
    save: () => order.push('save'),
    setTimer: (fn, delay) => {
      const timer = { fn, delay }
      timers.push(timer)
      return timer
    },
    clearTimer: () => {},
    random: () => 0,
    ...(options.verify ? { verify: options.verify } : {})
  })
  return {
    updater,
    fake,
    file,
    prefs,
    order,
    states,
    requests,
    timers,
    get downloads() {
      return downloads
    },
    get feeds() {
      return feeds
    }
  }
}

test('download stays un-installable until the signed artifact verifies; install flushes first', async (t) => {
  const gate = deferred()
  const { verifyFile } = require('@peernotes/core/lib/updates')
  const f = fixture(t, {
    verify: async (...args) => {
      await gate.promise
      return verifyFile(...args)
    }
  })
  const check = f.updater.check()
  await new Promise(setImmediate)
  assert.equal(f.fake.autoInstallOnAppQuit, false)
  assert.equal(f.updater.status().state, 'downloading')
  await f.updater.install()
  assert.equal(f.order.includes('install'), false)
  gate.resolve()
  assert.equal((await check).state, 'ready')
  assert.equal(f.fake.autoInstallOnAppQuit, true)
  assert.ok(f.states.some((s) => s.percent === 52))
  await f.updater.install()
  assert.deepEqual(f.order.slice(-6), ['flush', 'core.close', 'mcp.close', 'install', false, true])
  assert.equal(f.prefs['updates.lastCheck'], 123456)
  assert.equal(f.requests.length, 2)
  for (const { url, init } of f.requests) {
    assert.ok(url.startsWith('https://github.com/Hemant5harma/PeerNotes/releases/download/feed/desktop-stable.json'))
    assert.deepEqual(init.headers, { 'User-Agent': 'PeerNotes/0.1.0' })
    assert.equal(init.credentials, 'omit')
    assert.ok(init.signal instanceof AbortSignal)
  }
  assert.equal(f.timers[0].delay, 30000)
})

test('a mismatched file is deleted, never offered or installed', async (t) => {
  const f = fixture(t, { corrupt: true })
  const state = await f.updater.check()
  assert.equal(state.state, 'failed')
  assert.equal(state.reason, 'unverified')
  assert.equal(fs.existsSync(f.file), false)
  assert.equal(f.fake.autoInstallOnAppQuit, false)
  await f.updater.install()
  assert.equal(f.order.includes('flush'), false)
})

test('bad signature offers nothing and never contacts electron-updater', async (t) => {
  const f = fixture(t, { badSig: true })
  assert.equal((await f.updater.check()).reason, 'unverified')
  assert.equal(f.downloads, 0)
  assert.equal(f.feeds, 0)
  assert.equal(f.fake.autoInstallOnAppQuit, false)
})

test("another app's signed feed is refused and not remembered", async (t) => {
  const f = fixture(t, { app: 'server' })
  assert.equal((await f.updater.check()).reason, 'unverified')
  assert.equal(f.downloads, 0)
  assert.equal(f.prefs['updates.seenStable'], undefined)
})

for (const [installed, version] of [
  ['0.9.0', '0.9.0'],
  ['0.9.0-beta.2', '0.8.1']
]) {
  test(`no downgrade or equal-version offer: ${installed} -> ${version}`, async (t) => {
    const f = fixture(t, { installed, version })
    assert.equal((await f.updater.check()).state, 'up-to-date')
    assert.equal(f.downloads, 0)
  })
}

test('a replayed older signed feed reports stale, not up to date; channels remember separately', async (t) => {
  const prefs = {}
  const first = fixture(t, { installed: '0.9.0', version: '0.9.0', prefs })
  assert.equal((await first.updater.check()).state, 'up-to-date', 'first run with nothing remembered')
  assert.equal(prefs['updates.seenStable'], '0.9.0')
  const replay = fixture(t, { installed: '0.9.0', version: '0.8.0', prefs })
  const status = await replay.updater.check()
  assert.deepEqual([status.state, status.reason], ['failed', 'stale'])
  assert.equal(replay.downloads, 0)
  assert.equal(prefs['updates.seenStable'], '0.9.0', 'a stale feed never lowers what was seen')
  prefs['updates.channel'] = 'beta'
  const beta = fixture(t, { installed: '1.0.0-beta.1', version: '1.0.0-beta.1', channel: 'beta', prefs })
  assert.equal((await beta.updater.check()).state, 'up-to-date')
  const mirrored = fixture(t, { installed: '1.0.0', version: '1.0.0', prefs })
  assert.equal((await mirrored.updater.check()).state, 'up-to-date', 'Beta may mirror a stable release')
  prefs['updates.channel'] = 'stable'
  const back = fixture(t, { installed: '1.0.0-beta.1', version: '0.9.0', prefs })
  assert.equal((await back.updater.check()).state, 'up-to-date', 'leaving Beta: a lower stable feed is not stale')
  assert.deepEqual([prefs['updates.seenStable'], prefs['updates.seenBeta']], ['0.9.0', '1.0.0'])
})

test('disabled automatic checks send no request; manual check works; schedule has jitter', async (t) => {
  const f = fixture(t, { prefs: { 'updates.autoCheck': false } })
  f.updater.start()
  f.updater.start()
  assert.equal(f.timers.length, 1)
  assert.equal(f.timers[0].delay, 30000)
  await f.timers[0].fn()
  assert.equal(f.requests.length, 0)
  assert.equal(f.timers[1].delay, 5.5 * 60 * 60 * 1000)
  await f.updater.check()
  assert.equal(f.requests.length, 2)
  f.updater.stop()
})

test('unsupported installs report a release page without downloading', async (t) => {
  for (const options of [
    { platform: null },
    { platform: 'linux-x64-deb', packageSupport: { deb: false } },
    { platform: 'linux-x64-pacman', packageSupport: { pacman: false } }
  ]) {
    const f = fixture(t, options)
    assert.equal((await f.updater.check()).action, 'open-release-page')
    assert.equal(f.downloads, 0)
  }
})

test('Linux installer cancellation leaves verified update ready and resumes the old backend', async (t) => {
  for (const platform of ['linux-x64-deb', 'linux-x64-pacman']) {
    const f = fixture(t, { platform, cancel: true })
    await f.updater.check()
    await f.updater.install(false)
    assert.equal(f.updater.status().state, 'ready')
    assert.equal(f.fake.autoInstallOnAppQuit, true)
    assert.deepEqual(f.order.slice(-7), ['flush', 'core.close', 'mcp.close', 'install', true, false, 'reopen'])
  }
})

test('offline errors fail quietly and simultaneous checks share one request pair', async (t) => {
  const f = fixture(t, { offline: true })
  const [a, b] = await Promise.all([f.updater.check(), f.updater.check()])
  assert.equal(a.reason, 'network')
  assert.deepEqual(a, b)
  assert.equal(f.requests.length, 2)
  assert.ok(
    f.requests.every((request) => request.init.signal.aborted),
    'failed checks abort the companion request'
  )
})

test('feed requests time out after 30 seconds', async (t) => {
  const f = fixture(t, { hang: true })
  const checking = f.updater.check()
  assert.equal(f.timers[0].delay, 30000)
  f.timers[0].fn()
  assert.equal((await checking).reason, 'network')
  assert.equal(f.fake.autoInstallOnAppQuit, false)
})

test('platform detection prefers AppImage, then package-type, then installed /usr/lib path', () => {
  const base = {
    platform: 'linux',
    arch: 'x64',
    env: {},
    resourcesPath: '/usr/lib/peernotes/resources',
    execPath: '/usr/lib/peernotes/peernotes',
    read: () => {
      throw new Error('missing')
    },
    exists: () => false
  }
  assert.equal(detectPlatform({ ...base, platform: 'win32' }), 'win-x64-nsis')
  assert.equal(detectPlatform({ ...base, arch: 'arm64' }), null)
  assert.equal(
    detectPlatform({ ...base, env: { APPIMAGE: '/tmp/PeerNotes.AppImage' }, read: () => 'deb' }),
    'linux-x64-appimage'
  )
  for (const type of ['deb', 'pacman']) {
    assert.equal(detectPlatform({ ...base, read: () => type }), 'linux-x64-' + type)
    assert.equal(
      detectPlatform({ ...base, exists: (p) => p === '/usr/bin/' + (type === 'deb' ? 'dpkg' : 'pacman') }),
      'linux-x64-' + type
    )
  }
  assert.equal(detectPlatform({ ...base, execPath: '/opt/custom/peernotes', exists: () => true }), null)
})
