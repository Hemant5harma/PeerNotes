// Imported by control.test.mjs so the existing package/root test runners cover
// updates without changing the package manifest or adding dependencies.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import {
  createUpdater,
  loadUpdateConfig,
  inQuietWindow,
  healthy,
  startUpdateChecks,
  INSTALLED_VERSION
} from '../src/update/index.ts'
import { run } from '../src/commands/update.ts'

const require = createRequire(import.meta.url)
const { signManifest } = require('@peernotes/core/lib/updates.js')
const { keyPair } = require('hypercore-crypto')
const pair = keyPair()
const keys = [pair.publicKey.toString('hex')]
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'server-update-'))
const unitTemplate = fs.readFileSync(new URL('../deploy/peernotes-server.service', import.meta.url), 'utf8')
const olderUnitTemplate = unitTemplate
  .replace(
    /^(# Enrol BEFORE the first start).*\n# \(RestartPreventExitStatus.*\n/m,
    '$1 — `run` exits non-zero until the account is\n# linked, and Restart=always would otherwise crash-loop:\n'
  )
  .replace(/^# Exit 78:.*\n# device\).*\nRestartPreventExitStatus=78\n/m, '')
let count = 0

function writeApp(dir, version) {
  fs.mkdirSync(path.join(dir, 'packages/server'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'packages/server/package.json'), JSON.stringify({ version }))
  fs.writeFileSync(path.join(dir, 'app-bytes'), `app ${version}`)
}
function tree(dir) {
  const result = {}
  function visit(current, relative) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const rel = path.join(relative, entry.name)
      if (entry.isDirectory()) visit(path.join(current, entry.name), rel)
      else result[rel] = fs.readFileSync(path.join(current, entry.name)).toString('hex')
    }
  }
  visit(dir, '')
  return result
}
function fixture(settings = {}) {
  const base = path.join(root, String(++count))
  const env = {
    PEERNOTES_INSTALL_ROOT: path.join(base, 'install'),
    PEERNOTES_DATA: path.join(base, 'data'),
    PEERNOTES_BACKUP_DIR: path.join(base, 'backups'),
    PEERNOTES_UPDATE_STATE: path.join(base, 'state/state.json'),
    PEERNOTES_UPDATE_FEED: 'https://test.invalid/feed',
    ...settings
  }
  const config = loadUpdateConfig(env)
  fs.mkdirSync(config.root, { recursive: true })
  writeApp(path.join(config.root, 'app'), '0.1.0')
  fs.mkdirSync(path.join(config.data, 'core'), { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(config.data, 'core/notes'), Buffer.from([0, 1, 2, 255]))
  fs.writeFileSync(path.join(config.data, 'secret.key'), 'test-only', { mode: 0o600 })
  let now = new Date(2026, 10, 24, 3, 30).getTime()
  const calls = []
  const requests = []
  const logs = []
  let manifest
  let sig
  let bytes
  let health = () => ({ coreOpen: true, allSpacesLoaded: true })
  let commandHook = () => {}
  let docker = false
  let space = Number.MAX_SAFE_INTEGER
  const ops = {
    fs: {
      ...fs,
      existsSync: (p) => (p === '/.dockerenv' ? docker : fs.existsSync(p)),
      statfsSync: (p) => ({ ...fs.statfsSync(p), bavail: space, bsize: 1 })
    },
    now: () => new Date(now),
    sleep: async (ms) => {
      now += ms
    },
    log: (message) => logs.push(message),
    health: async () => health(),
    fetch: async (url, options) => {
      requests.push({ url, options })
      if (url.endsWith('.json.sig')) return new Response(sig)
      if (url.endsWith('.json')) return new Response(JSON.stringify(manifest))
      return new Response(bytes)
    },
    exec: async (command, args, cwd) => {
      calls.push({ command, args, cwd })
      await commandHook(command, args)
      if (command === 'cp') fs.cpSync(args[2], args[3], { recursive: true, preserveTimestamps: true })
      if (command === 'tar')
        execFileSync(
          'tar',
          [
            '-xzf',
            path.relative(root, args[1]).replace(/\\/g, '/'),
            '-C',
            path.relative(root, args[3]).replace(/\\/g, '/')
          ],
          { cwd: root }
        )
    }
  }
  function release(version = '0.9.0', unit, app = 'server') {
    const bundle = path.join(base, `bundle-${version}`)
    writeApp(bundle, version)
    if (unit) writeUnitTemplate(bundle, unit)
    fs.writeFileSync(path.join(bundle, 'package-lock.json'), '{}')
    const tarball = path.join(base, 'bundle.tar.gz')
    execFileSync('tar', ['-czf', 'bundle.tar.gz', '-C', path.basename(bundle), '.'], { cwd: base })
    bytes = fs.readFileSync(tarball)
    manifest = {
      v: 1,
      app,
      version,
      channel: 'stable',
      date: '2026-11-24',
      notes: '',
      minSchema: 3,
      artifacts: [
        {
          platform: 'server-tar',
          file: 'server.tar.gz',
          url: 'https://test.invalid/server.tar.gz',
          size: bytes.length,
          sha256: crypto.createHash('sha256').update(bytes).digest('hex')
        }
      ]
    }
    sig = signManifest(manifest, pair.secretKey)
  }
  release()
  const options = { ops, keys, version: '0.1.0' }
  return {
    env,
    config,
    ops,
    calls,
    requests,
    logs,
    options,
    updater: () => createUpdater(config, options),
    release,
    setHealth: (fn) => {
      health = fn
    },
    setHook: (fn) => {
      commandHook = fn
    },
    setSpace: (value) => {
      space = value
    },
    setDocker: () => {
      docker = true
    },
    advance: (ms) => {
      now += ms
    },
    tamper: () => {
      manifest.version = '9.9.9'
    },
    corruptDownload: () => {
      bytes = Buffer.from('corrupt')
    },
    state: () => JSON.parse(fs.readFileSync(config.state, 'utf8'))
  }
}

function writeUnitTemplate(app, unit) {
  const directory = path.join(app, 'packages/server/deploy')
  fs.mkdirSync(directory, { recursive: true })
  fs.writeFileSync(path.join(directory, 'peernotes-server.service'), unit)
}

function installerUnit(template) {
  return template
    .replace(/^WorkingDirectory=.*$/m, 'WorkingDirectory=/opt/peernotes/app')
    .replace(
      /^ExecStart=.*$/m,
      'ExecStart=/opt/peernotes/node/bin/node /opt/peernotes/app/packages/server/bin/peernotes-server.mjs run'
    )
}

try {
  // Config / local-time windows, including midnight and exclusive end time.
  const defaults = loadUpdateConfig({})
  assert.equal(defaults.channel, 'stable')
  assert.equal(defaults.auto, true)
  assert.equal(defaults.checks, true)
  assert.equal(defaults.window, '03:00-05:00')
  assert.throws(() => loadUpdateConfig({ PEERNOTES_UPDATE_CHANNEL: 'nightly' }))
  assert.throws(() => loadUpdateConfig({ PEERNOTES_AUTO_UPDATE: 'yes' }))
  for (const window of ['25:00-05:00', '03:60-05:00', '03:00-03:00', 'bad']) {
    assert.throws(() => inQuietWindow(window, new Date()))
  }
  assert.equal(inQuietWindow('03:00-05:00', new Date(2026, 0, 1, 3)), true)
  assert.equal(inQuietWindow('03:00-05:00', new Date(2026, 0, 1, 5)), false)
  assert.equal(inQuietWindow('23:00-02:00', new Date(2026, 0, 1, 1)), true)
  assert.equal(inQuietWindow('23:00-02:00', new Date(2026, 0, 1, 12)), false)
  assert.equal(healthy({ linked: true, spaces: [] }), false)
  assert.equal(healthy({ coreOpen: true, allSpacesLoaded: false }), false)

  // Signed manifest, privacy and request deadline; installation keeps 2 backups.
  {
    const t = fixture()
    for (const [i, version] of ['0.9.0', '1.0.0', '1.1.0'].entries()) {
      if (i) t.release(version)
      const updater = t.updater()
      const manifest = await updater.check()
      assert.equal(manifest.version, version)
      assert.equal(await updater.apply(manifest), 'ok')
      assert.equal(t.state().last.result, 'ok')
      assert.equal(t.state().last.version, version)
      assert.equal(fs.readFileSync(path.join(t.config.root, 'app/app-bytes'), 'utf8'), `app ${version}`)
      t.advance(1000)
    }
    assert.equal(fs.readdirSync(t.config.backups).length, 2)
    assert.deepEqual(t.requests[0].options.headers, { 'User-Agent': 'PeerNotes-server/0.1.0' })
    assert.equal(t.requests[0].options.credentials, 'omit')
    assert.ok(t.requests[0].options.signal instanceof AbortSignal)
    assert.equal(t.requests[0].url, 'https://test.invalid/feed/server-stable.json')
    assert.equal(t.requests[1].url, 'https://test.invalid/feed/server-stable.json.sig')
    assert.ok(t.calls.some((c) => c.command === 'npm' && c.args.includes('--omit=dev')))
    const stops = t.calls.filter((c) => c.command === 'systemctl').map((c) => c.args[0])
    assert.deepEqual(stops, ['stop', 'start', 'stop', 'start', 'stop', 'start'])
    const callsBeforeStaleInstall = t.calls.length
    const staleManifest = await t.updater().check()
    assert.equal(await t.updater().apply(staleManifest), 'ok', 'an old process cannot reinstall the current release')
    assert.equal(t.calls.length, callsBeforeStaleInstall)
    if (process.platform !== 'win32') {
      const backup = fs.readdirSync(t.config.backups)[0]
      assert.equal(fs.statSync(path.join(t.config.backups, backup, 'secret.key')).mode & 0o777, 0o600)
    }
  }

  // Another app's signed feed is refused.
  {
    const t = fixture()
    t.release('0.9.0', undefined, 'desktop')
    await assert.rejects(t.updater().check(), /update check failed/)
  }

  // New app mutates data then fails health: recovery is byte-for-byte and
  // --auto never retries even after an intervening successful check.
  {
    const t = fixture()
    const beforeData = tree(t.config.data)
    const beforeApp = tree(path.join(t.config.root, 'app'))
    let probes = 0
    t.setHealth(() => {
      probes++
      if (fs.readFileSync(path.join(t.config.root, 'app/app-bytes'), 'utf8') === 'app 0.9.0') {
        fs.writeFileSync(path.join(t.config.data, 'core/notes'), 'new schema')
        fs.writeFileSync(path.join(t.config.data, 'added'), 'new app')
        return { coreOpen: true, allSpacesLoaded: false }
      }
      return { coreOpen: true, allSpacesLoaded: true }
    })
    const rejectedManifest = await t.updater().check()
    assert.equal(await t.updater().apply(rejectedManifest), 'failed')
    assert.ok(probes >= 120)
    assert.deepEqual(tree(t.config.data), beforeData)
    assert.deepEqual(tree(path.join(t.config.root, 'app')), beforeApp)
    assert.deepEqual(t.state().failed, ['0.9.0'])
    const calls = t.calls.length
    assert.equal(await run({ auto: true }, { env: t.env, ...t.options }), 0)
    assert.equal(t.calls.length, calls)
    assert.equal(
      await t.updater().apply(rejectedManifest),
      'failed',
      'stale checked manifests are rechecked under the install lock'
    )
    assert.equal(t.calls.length, calls)
    assert.equal(t.state().available, null)
    // The failed-version history survives checks and later results.
    t.release('1.0.0')
    assert.equal(await t.updater().apply(await t.updater().check()), 'ok')
    t.release('0.9.0')
    assert.equal(await t.updater().check(), null)
  }

  // Full disk: no stop, no backup and no app/data changes.
  {
    const t = fixture()
    const before = tree(t.config.data)
    t.setSpace(0)
    assert.equal(await t.updater().apply(await t.updater().check()), 'disk-full')
    assert.equal(t.state().last.result, 'disk-full')
    assert.ok(!t.calls.some((c) => c.command === 'systemctl' || c.command === 'cp'))
    assert.deepEqual(tree(t.config.data), before)
    assert.equal(fs.readFileSync(path.join(t.config.root, 'app/app-bytes'), 'utf8'), 'app 0.1.0')
  }

  // Manual rollback uses the matching app and newest backup, including data.
  {
    const t = fixture()
    const before = tree(t.config.data)
    assert.equal(await t.updater().apply(await t.updater().check()), 'ok')
    fs.writeFileSync(path.join(t.config.data, 'core/notes'), 'post-update')
    t.advance(1000)
    assert.equal(await run({ rollback: true }, { env: t.env, ...t.options }), 0)
    assert.deepEqual(tree(t.config.data), before)
    assert.equal(fs.readFileSync(path.join(t.config.root, 'app/app-bytes'), 'utf8'), 'app 0.1.0')
    assert.equal(t.state().last.version, '0.1.0')
    assert.equal(fs.readFileSync(path.join(t.config.root, 'app.prev/app-bytes'), 'utf8'), 'app 0.9.0')
    // A second rollback is reversible too.
    t.advance(1000)
    assert.equal(await t.updater().rollback(), 'ok')
    assert.equal(fs.readFileSync(path.join(t.config.data, 'core/notes'), 'utf8'), 'post-update')
  }

  // A failed manual rollback itself restores the app and data it started with.
  {
    const t = fixture()
    assert.equal(await t.updater().apply(await t.updater().check()), 'ok')
    fs.writeFileSync(path.join(t.config.data, 'core/notes'), 'newer live data')
    const currentData = tree(t.config.data)
    t.advance(1000)
    t.setHealth(() => ({
      coreOpen: true,
      allSpacesLoaded: fs.readFileSync(path.join(t.config.root, 'app/app-bytes'), 'utf8') === 'app 0.9.0'
    }))
    assert.equal(await t.updater().rollback(), 'failed')
    assert.deepEqual(tree(t.config.data), currentData)
    assert.equal(fs.readFileSync(path.join(t.config.root, 'app/app-bytes'), 'utf8'), 'app 0.9.0')
    assert.equal(fs.readFileSync(path.join(t.config.root, 'app.prev/app-bytes'), 'utf8'), 'app 0.1.0')
  }

  // Tampered feeds and corrupted artifacts are refused before stopping.
  {
    const t = fixture()
    t.tamper()
    await assert.rejects(t.updater().check(), /unverified/)
    assert.equal(t.calls.length, 0)
    assert.equal(fs.existsSync(t.config.state), false)
  }
  {
    const t = fixture()
    const manifest = await t.updater().check()
    t.corruptDownload()
    await assert.rejects(t.updater().apply(manifest), /verified/)
    assert.equal(t.calls.length, 0)
    assert.deepEqual(fs.readdirSync(t.config.root), ['app'])
  }

  // Docker / non-installer layouts only report availability.
  for (const docker of [true, false]) {
    const t = fixture()
    if (docker) t.setDocker()
    else fs.renameSync(path.join(t.config.root, 'app'), path.join(t.config.root, 'source'))
    const beforeInstall = tree(t.config.root)
    const beforeData = tree(t.config.data)
    assert.equal(await run({}, { env: t.env, ...t.options }), 0)
    assert.equal(fs.existsSync(t.config.state), false, 'report-only mode keeps the installer state read-only')
    assert.ok(t.logs.some((line) => line.includes('0.9.0 available')))
    assert.equal(t.calls.length, 0)
    assert.deepEqual(tree(t.config.root), beforeInstall)
    const afterData = tree(t.config.data)
    const history = afterData['update-feed-state.json']
    assert.deepEqual(JSON.parse(Buffer.from(history, 'hex').toString()), { seen: { stable: '0.9.0' } })
    delete afterData['update-feed-state.json']
    assert.deepEqual(afterData, beforeData)
  }

  // --auto respects both switches and quiet hours; --check is always explicit.
  for (const setting of [{ PEERNOTES_AUTO_UPDATE: '0' }, { PEERNOTES_UPDATE_WINDOW: '10:00-11:00' }]) {
    const t = fixture(setting)
    assert.equal(await run({ auto: true }, { env: t.env, ...t.options }), 0)
    assert.equal(t.state().available, '0.9.0')
    assert.equal(t.calls.length, 0)
  }
  {
    const t = fixture({ PEERNOTES_UPDATE_CHECK: '0' })
    assert.equal(await run({ auto: true }, { env: t.env, ...t.options }), 0)
    assert.equal(t.requests.length, 0)
    assert.equal(await run({ check: true }, { env: t.env, ...t.options }), 0)
    assert.equal(t.state().available, '0.9.0')
    assert.equal(t.calls.length, 0)
  }
  {
    const t = fixture()
    assert.equal(await run({ auto: true }, { env: t.env, ...t.options }), 0)
    assert.equal(t.state().last.result, 'ok')
  }

  // Copy / swap / start failures recover without erasing the only data copy.
  for (const failure of ['backup', 'start', 'swap', 'restore']) {
    const t = fixture()
    const before = tree(t.config.data)
    let failed = false
    t.setHook((command, args) => {
      if (
        !failed &&
        ((failure === 'backup' && command === 'cp') ||
          (failure === 'start' && command === 'systemctl' && args[0] === 'start'))
      ) {
        failed = true
        throw new Error('injected failure')
      }
      if (failure === 'restore' && command === 'cp' && args[2].startsWith(t.config.backups)) {
        fs.mkdirSync(args[3], { recursive: true })
        fs.writeFileSync(path.join(args[3], 'partial'), 'incomplete copy')
        throw new Error('injected restore failure')
      }
    })
    if (failure === 'swap') {
      t.ops.fs.renameSync = (from, to) => {
        if (!failed && from === path.join(t.config.root, 'app.new')) {
          failed = true
          throw new Error('injected swap failure')
        }
        fs.renameSync(from, to)
      }
    }
    if (failure === 'restore') t.setHealth(() => ({ coreOpen: false, allSpacesLoaded: false }))
    const updater = t.updater()
    if (failure === 'restore') {
      await assert.rejects(updater.apply(await updater.check()), /restore failure/)
      assert.ok(fs.readdirSync(t.config.backups).length > 0, 'backup retained after failed restore')
    } else assert.equal(await updater.apply(await updater.check()), 'failed')
    assert.deepEqual(tree(t.config.data), before)
    assert.equal(fs.readFileSync(path.join(t.config.root, 'app/app-bytes'), 'utf8'), 'app 0.1.0')
    assert.equal(t.state().last.result, 'failed')
  }

  // A pre-existing stage and installer lock are never removed by a new attempt.
  for (const obstruction of ['app.new', '.update-lock']) {
    const t = fixture()
    fs.mkdirSync(path.join(t.config.root, obstruction))
    fs.writeFileSync(path.join(t.config.root, obstruction, 'keep'), 'keep')
    await assert.rejects(t.updater().apply(await t.updater().check()))
    assert.equal(fs.readFileSync(path.join(t.config.root, obstruction, 'keep'), 'utf8'), 'keep')
  }
  {
    const t = fixture()
    await t.updater().check()
    const stateBefore = fs.readFileSync(t.config.state)
    const stateLock = path.join(path.dirname(t.config.state), '.state-lock')
    fs.mkdirSync(stateLock)
    fs.writeFileSync(path.join(stateLock, 'keep'), 'other writer')
    await assert.rejects(t.updater().check(), /check failed/)
    assert.deepEqual(fs.readFileSync(t.config.state), stateBefore, 'overlapping check cannot replace a newer result')
    assert.equal(fs.readFileSync(path.join(stateLock, 'keep'), 'utf8'), 'other writer')
  }

  // Runtime schedules exactly daily; disabled checks create no timer/network;
  // an overlapping tick is ignored and failures are quiet.
  {
    const t = fixture()
    const checker = createUpdater(t.config, { ...t.options, persistChecks: false })
    assert.equal((await checker.check()).version, '0.9.0')
    assert.equal(checker.readState().available, '0.9.0', 'runtime reports its daily check')
    assert.equal(fs.existsSync(t.config.state), false, 'runtime never writes privileged state')
    t.advance(1000)
    t.release('1.0.0')
    await t.updater().check()
    assert.equal(checker.readState().available, '1.0.0', 'newer root check supersedes cached availability')
  }
  // A replayed older signed feed is reported stale, not "no update"; the newest
  // seen version is kept per channel, so leaving beta is not a rollback.
  {
    const t = fixture({ PEERNOTES_UPDATE_CHANNEL: 'beta' })
    t.release('1.0.0')
    assert.equal((await t.updater().check()).version, '1.0.0', 'first run with no state')
    const checkedAt = t.state().checkedAt
    t.advance(1000)
    t.release('0.9.0')
    assert.equal(await t.updater().check(), null)
    assert.match(t.logs.at(-1), /beta feed offers 0\.9\.0.*stale or rolled back/)
    assert.equal(t.state().checkedAt, checkedAt, 'a stale feed is not a successful check')
    assert.deepEqual(t.state().seen, { beta: '1.0.0' })
    const stable = createUpdater({ ...t.config, channel: 'stable' }, t.options)
    assert.equal((await stable.check()).version, '0.9.0', 'a lower stable feed after beta is not stale')
    assert.deepEqual(t.state().seen, { beta: '1.0.0', stable: '0.9.0' })
    const runtime = fixture()
    const checker = () => createUpdater(runtime.config, { ...runtime.options, persistChecks: false })
    runtime.release('1.0.0')
    assert.equal((await checker().check()).version, '1.0.0')
    runtime.release('0.9.0')
    assert.equal(await checker().check(), null, 'a restarted server remembers the verified feed')
    assert.equal(fs.existsSync(runtime.config.state), false)
  }
  {
    let tick
    let period
    let canceled = false
    let checked = 0
    let finish
    const timers = {
      every(fn, ms) {
        tick = fn
        period = ms
        return () => {
          canceled = true
        }
      }
    }
    const updater = {
      check() {
        checked++
        return new Promise((resolve) => {
          finish = resolve
        })
      }
    }
    const stop = startUpdateChecks(updater, true, timers)
    assert.equal(period, 86400000)
    assert.equal(checked, 0)
    tick()
    tick()
    assert.equal(checked, 1)
    finish()
    await new Promise((resolve) => setImmediate(resolve))
    tick()
    assert.equal(checked, 2)
    finish()
    await stop()
    assert.equal(canceled, true)
    tick()
    assert.equal(checked, 2)
    const disabled = startUpdateChecks(
      {
        check() {
          throw new Error('must not check')
        }
      },
      false,
      {
        every() {
          throw new Error('must not schedule')
        }
      }
    )
    await disabled()
    let quietTick
    const quietStop = startUpdateChecks(
      {
        check: async () => {
          throw new Error('offline')
        }
      },
      true,
      {
        every(fn) {
          quietTick = fn
          return () => {}
        }
      }
    )
    quietTick()
    await quietStop()
    let cancelTick
    let activeSignal
    const cancelStop = startUpdateChecks(
      {
        check(signal) {
          activeSignal = signal
          return new Promise((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
          )
        }
      },
      true,
      {
        every(fn) {
          cancelTick = fn
          return () => {}
        }
      }
    )
    cancelTick()
    await cancelStop()
    assert.equal(activeSignal.aborted, true, 'shutdown cancels an in-flight check before closing the core')
  }
  assert.match(INSTALLED_VERSION, /^\d+\.\d+\.\d+/)

  await test('the installer rejects an older signed feed after the service saw a newer one', async () => {
    const t = fixture()
    const checker = createUpdater(t.config, { ...t.options, persistChecks: false })
    t.release('0.1.3')
    assert.equal((await checker.check()).version, '0.1.3')
    t.release('0.1.2')
    assert.equal(await run({ auto: true }, { env: t.env, ...t.options }), 0)
    assert.equal(fs.readFileSync(path.join(t.config.root, 'app/app-bytes'), 'utf8'), 'app 0.1.0')
    assert.equal(t.calls.length, 0)
    assert.deepEqual(t.state().seen, { stable: '0.1.3' })
  })

  await test('the installer checks fresh service history after staging and before activation', async () => {
    for (const during of ['npm', 'cp']) {
      const t = fixture()
      t.release('0.1.2')
      const updater = t.updater()
      const candidate = await updater.check()
      const checker = createUpdater(t.config, { ...t.options, persistChecks: false })
      t.setHook(async (command) => {
        if (command !== during) return
        t.release('0.1.3')
        assert.equal((await checker.check()).version, '0.1.3')
      })
      assert.equal(await updater.apply(candidate), 'ok')
      assert.equal(fs.readFileSync(path.join(t.config.root, 'app/app-bytes'), 'utf8'), 'app 0.1.0')
      assert.ok(t.calls.some(({ command }) => command === during))
      const actions = t.calls.filter(({ command }) => command === 'systemctl').map(({ args }) => args[0])
      assert.deepEqual(actions, during === 'npm' ? [] : ['stop', 'start'])
      if (during === 'cp') assert.deepEqual(fs.readdirSync(t.config.backups), [])
      assert.deepEqual(t.state().seen, { stable: '0.1.3' })
      assert.equal(t.state().available, null)
    }
  })

  await test('activation refreshes the installer-managed systemd unit and reloads it best effort', async () => {
    for (const scenario of ['managed', 'custom', 'reload failure']) {
      const t = fixture()
      const unit = path.join(path.dirname(t.config.root), 'peernotes-server.service')
      const oldUnit = installerUnit(olderUnitTemplate)
      const installed = scenario === 'custom' ? oldUnit.replace('RestartSec=5s', 'RestartSec=20s') : oldUnit
      fs.writeFileSync(unit, installed)
      writeUnitTemplate(path.join(t.config.root, 'app'), olderUnitTemplate)
      t.release('0.1.1', unitTemplate)
      t.ops.systemdUnitPath = () => unit
      t.setHook((command, args) => {
        if (command === 'systemctl' && args[0] === 'daemon-reload' && scenario === 'reload failure') {
          throw new Error('injected daemon-reload failure')
        }
      })
      const updater = t.updater()
      assert.equal(await updater.apply(await updater.check()), 'ok')
      assert.equal(t.state().last.result, 'ok')
      assert.equal(fs.readFileSync(unit, 'utf8'), scenario === 'custom' ? installed : installerUnit(unitTemplate))
      const actions = t.calls.filter(({ command }) => command === 'systemctl').map(({ args }) => args[0])
      assert.deepEqual(actions, scenario === 'custom' ? ['stop', 'start'] : ['stop', 'start', 'daemon-reload'])
    }
  })

  console.log('update tests passed (signed feeds, backups, recovery, disk, rollback, Docker, windows, daily checks)')
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
