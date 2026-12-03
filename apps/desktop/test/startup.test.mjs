// Exercise the real main-process IPC handler with a delayed backend. No real
// profile, network, keystore, or Electron window is touched by these tests.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { EventEmitter } from 'node:events'
import './updater.test.mjs'

const nodeRequire = createRequire(import.meta.url)
const mainDir = fileURLToPath(new URL('../main/', import.meta.url))
const source = fs.readFileSync(path.join(mainDir, 'main.js'), 'utf8')
const deferred = () => {
  let resolve
  const promise = new Promise((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function boot({ fail = false, failLoad = false, update = null } = {}) {
  const opened = deferred()
  const seeded = deferred()
  const handlers = new Map()
  const requests = []
  let opens = 0
  let loads = 0
  const lifecycle = []
  let updateOptions
  const updateApi = {
    stop() {},
    status: () => ({ state: 'ready' }),
    check: async () => {
      lifecycle.push('check')
      return updateApi.status()
    },
    install: async () => {
      await updateOptions.cleanQuit(() => {
        lifecycle.push('quitAndInstall')
        return update !== 'cancel'
      })
      return updateApi.status()
    }
  }
  const coreModule = {
    SpacesCore: class extends EventEmitter {
      async open() {
        opens++
        await opened.promise
        if (fail) throw new Error('Test storage unavailable')
        this.opened = true
      }
      async ensurePersonalSpace() {
        await seeded.promise
      }
      async close() {
        lifecycle.push('core.close')
        this.opened = false
      }
    },
    createDispatcher: () => ({
      async handle(method) {
        requests.push(method)
        return { ok: true, result: [{ spaceId: 'existing-space', name: 'My old notes' }] }
      }
    })
  }
  const app = new EventEmitter()
  Object.assign(app, {
    requestSingleInstanceLock: () => true,
    getPath: () => '/unused-test-profile',
    whenReady: () => new Promise(() => {})
  })
  const electron = {
    app,
    globalShortcut: { unregisterAll() {}, register: () => true },
    protocol: { registerSchemesAsPrivileged() {} },
    ipcMain: {
      on() {},
      handle(name, handler) {
        handlers.set(name, handler)
      }
    }
  }
  vm.runInNewContext(
    source,
    {
      __dirname: mainDir,
      process: { argv: [] },
      setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
      clearTimeout,
      require(name) {
        if (name === 'electron') return electron
        if (name === './updater' && update)
          return {
            detectPlatform: () => 'win-x64-nsis',
            createUpdater: (options) => {
              updateOptions = options
              return updateApi
            }
          }
        if (name === 'electron-updater' && update) return { autoUpdater: {} }
        if (name === '@peernotes/core') {
          loads++
          if (failLoad && loads === 1) throw new Error('Test module load failed')
          return coreModule
        }
        if (name === 'path') return path
        if (name === 'url') return { pathToFileURL }
        if (name === './spellcheck-utils') return nodeRequire(path.join(mainDir, 'spellcheck-utils.js'))
        if (name === './erase') return nodeRequire(path.join(mainDir, 'erase.js'))
        if (name === './mcp-approval') return nodeRequire(path.join(mainDir, 'mcp-approval.js'))
        if (name === 'fs')
          return {
            writeFileSync() {},
            readFileSync() {
              throw Object.assign(new Error('Missing'), { code: 'ENOENT' })
            },
            existsSync: () => false
          }
        if (name === 'child_process' || name === './mcp' || name === './mcp-retry' || name === './export-utils')
          return {}
        throw new Error('Unexpected dependency: ' + name)
      }
    },
    { filename: 'main.js' }
  )
  const invoke = (method, event = { senderFrame: { url: 'file:///app/index.html' } }, params = {}) =>
    handlers.get('peernotes:invoke')(event, { method, params })
  return {
    invoke,
    opened,
    seeded,
    requests,
    lifecycle,
    get updateOptions() {
      return updateOptions
    },
    get opens() {
      return opens
    }
  }
}

// A cold-start read waits even after core.opened becomes true: seeding
// must finish before any data RPC can see the backend.
const cold = boot()
let settled = false
const spaces = cold.invoke('spaces.list').then((value) => {
  settled = true
  return value
})
assert.equal(cold.opens, 1)
assert.equal(settled, false)
cold.opened.resolve()
await new Promise(setImmediate)
const account = cold.invoke('account.status')
const retry = cold.invoke('app.retryOpen')
await new Promise(setImmediate)
assert.equal(settled, false)
assert.equal(cold.opens, 1, 'concurrent calls share startup, including seeding')
assert.equal(cold.requests.length, 0)
cold.seeded.resolve()
assert.equal((await spaces).result[0].name, 'My old notes')
assert.equal((await account).ok, true)
assert.equal((await retry).ok, true)
assert.equal((await cold.invoke('spaces.list')).result.length, 1)
assert.equal(cold.opens, 1, 'warm reads reuse the open backend')

// Failed startup returns an error, never a successful empty list. Retrying
// starts a new attempt rather than retaining a rejected startup promise.
const broken = boot({ fail: true })
const failure = broken.invoke('spaces.list')
broken.opened.resolve()
assert.equal((await failure).error.message, 'Test storage unavailable')
assert.equal((await broken.invoke('app.retryOpen')).ok, false)
assert.equal(broken.opens, 2)

// Failure before the first await (such as loading a native addon) must also
// release the startup promise so a successful retry can actually reopen.
const recovered = boot({ failLoad: true })
assert.equal((await recovered.invoke('spaces.list')).error.message, 'Test module load failed')
recovered.opened.resolve()
recovered.seeded.resolve()
assert.equal((await recovered.invoke('app.retryOpen')).ok, true)
assert.equal((await recovered.invoke('spaces.list')).result[0].name, 'My old notes')

const rejected = boot()
assert.equal((await rejected.invoke('spaces.list', { senderFrame: { url: 'https://example.com' } })).ok, false)
assert.equal(rejected.opens, 0, 'untrusted senders cannot start the backend')
console.log('PASS startup.test.mjs (cold start, seeding, concurrent reads, failure, retry, sender validation)')

// Exercise the real IPC and quit path: core.close cannot precede the renderer's
// flush acknowledgement, and cancellation reopens the old backend.
for (const update of ['install', 'cancel']) {
  const f = boot({ update })
  f.opened.resolve()
  f.seeded.resolve()
  await f.invoke('spaces.list')
  assert.equal((await f.invoke('app.update.status')).result.state, 'ready')
  await f.invoke('app.update.check')
  const installing = f.invoke('app.update.install')
  assert.deepEqual(f.lifecycle, ['check'], 'installation waits for the flush acknowledgement')
  await f.invoke('app.flushed')
  assert.equal((await installing).ok, true)
  assert.deepEqual(f.lifecycle, ['check', 'core.close', 'quitAndInstall'])
  assert.equal(f.opens, update === 'cancel' ? 2 : 1)
  assert.equal((await f.invoke('app.setPref', undefined, { key: 'updates.channel', value: 'beta' })).ok, true)
  assert.equal(f.updateOptions.prefs['updates.channel'], 'beta')
  assert.equal((await f.invoke('app.setPref', undefined, { key: 'updates.autoCheck', value: false })).ok, true)
  for (const [key, value] of [
    ['updates.channel', 'nightly'],
    ['updates.autoCheck', 'yes'],
    ['updates.lastCheck', 3]
  ]) {
    assert.equal((await f.invoke('app.setPref', undefined, { key, value })).ok, false)
  }
}
console.log('PASS updater main-process IPC and clean quit integration')
