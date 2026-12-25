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
const { allowPermission } = nodeRequire('../main/permissions.js')
{
  const contents = {}
  const win = { webContents: contents, isDestroyed: () => false }
  const request = { isMainFrame: true, requestingUrl: new URL('../dist/index.html', import.meta.url).href }
  assert.ok(allowPermission(win, contents, 'fullscreen', request))
  assert.ok(allowPermission(null, {}, 'clipboard-sanitized-write', {}))
  assert.equal(allowPermission(win, {}, 'fullscreen', request), false)
  assert.equal(allowPermission(win, contents, 'fullscreen', { ...request, isMainFrame: false }), false)
  assert.equal(
    allowPermission(win, contents, 'fullscreen', { ...request, requestingUrl: 'https://example.org' }),
    false
  )
  assert.equal(allowPermission(win, contents, 'automatic-fullscreen', request), false)
  assert.equal(allowPermission(win, contents, 'display-capture', request), false)
}
const source = fs.readFileSync(path.join(mainDir, 'main.js'), 'utf8')
const deferred = () => {
  let resolve
  const promise = new Promise((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function boot({
  fail = false,
  failLoad = false,
  update = null,
  windows = false,
  answers = [],
  fastTimers = false,
  savedSettings,
  aiRequests
} = {}) {
  const opened = deferred()
  const seeded = deferred()
  const handlers = new Map()
  const requests = []
  const calls = []
  const noteFiles = []
  let opens = 0
  let loads = 0
  const lifecycle = []
  const sent = []
  const timeouts = []
  const prompts = []
  let window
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
      async handle(method, params) {
        requests.push(method)
        calls.push([method, params])
        if (method === 'privacy.writing')
          return params.noteId === 'private' ? { ok: false } : { ok: true, result: { folderIds: ['allowed'] } }
        return { ok: true, result: [{ spaceId: 'existing-space', name: 'My old notes' }] }
      }
    })
  }
  const app = new EventEmitter()
  Object.assign(app, {
    requestSingleInstanceLock: () => true,
    getPath: () => '/unused-test-profile',
    getVersion: () => '0.1.0',
    whenReady: () => new Promise(() => {}),
    exit: () => lifecycle.push('app.exit')
  })
  const electron = {
    app,
    BrowserWindow: class extends EventEmitter {
      constructor() {
        super()
        window = this
        this.webContents = new EventEmitter()
        this.webContents.mainFrame = { url: 'file:///app/index.html' }
        this.webContents.send = (...args) => sent.push(args)
      }
      isDestroyed() {
        return false
      }
      loadFile() {}
      isMinimized() {
        return false
      }
      show() {
        lifecycle.push('window.show')
      }
      focus() {}
      hide() {
        lifecycle.push('window.hide')
      }
    },
    nativeTheme: { shouldUseDarkColors: false },
    dialog: {
      // Answers by button label; with no answer left the question stays open until aborted.
      showMessageBox: (_win, options) =>
        new Promise((resolve) => {
          prompts.push(options)
          options.signal.addEventListener('abort', () => resolve({ response: options.cancelId }))
          if (answers.length > 0) resolve({ response: options.buttons.indexOf(answers.shift()) })
        })
    },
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
    // Create the real window handlers without running the unrelated ready setup.
    windows ? source.replace('  app.whenReady().then(', '  createWindow()\n  app.whenReady().then(') : source,
    {
      __dirname: mainDir,
      process: { argv: [], platform: windows ? 'win32' : undefined },
      setTimeout: (fn, ms) => {
        timeouts.push(ms)
        return fastTimers ? setImmediate(fn) : setTimeout(fn, ms).unref()
      },
      clearTimeout,
      AbortController,
      clearInterval,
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
        if (name === './permissions') return { allowPermission }
        if (name === './spellcheck-utils') return nodeRequire(path.join(mainDir, 'spellcheck-utils.js'))
        if (name === './erase') return nodeRequire(path.join(mainDir, 'erase.js'))
        if (name === './ai-writing' && aiRequests)
          return {
            createAiWriting: () => ({
              invoke(method, input) {
                aiRequests.push([method, input])
                return { ok: true, result: 'done' }
              },
              abortRequests() {}
            })
          }
        if (name === './ai-writing') return nodeRequire(path.join(mainDir, 'ai-writing.js'))
        if (name === './note-file') {
          return {
            createNoteFile: () => ({
              close() {},
              write: (params) => {
                noteFiles.push(params)
                return { fileName: 'Note.md' }
              },
              showSaved: () => noteFiles.push('reveal')
            }),
            validNoteFile: nodeRequire(path.join(mainDir, 'note-file.js')).validNoteFile
          }
        }
        if (name === './mcp-clients') return nodeRequire(path.join(mainDir, 'mcp-clients.js'))
        if (name === './mcp-approval') return nodeRequire(path.join(mainDir, 'mcp-approval.js'))
        if (name === 'fs')
          return {
            writeFileSync() {},
            readFileSync(file) {
              if (savedSettings && file.endsWith('settings.json')) return JSON.stringify(savedSettings)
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
    app,
    window,
    sent,
    timeouts,
    prompts,
    invoke,
    opened,
    seeded,
    requests,
    calls,
    noteFiles,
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

// A private selection must never reach a writing provider. Legacy secrets
// and blanket permissions must never transfer to the new desktop clients.
{
  const aiRequests = []
  const f = boot({
    windows: true,
    aiRequests,
    savedSettings: { aiAccess: true, mcpToken: 'old-key', mcpSpaces: { work: 'write' }, mcpWriteMode: 'all' }
  })
  const sender = f.window.webContents
  const event = { sender, senderFrame: sender.mainFrame }
  f.opened.resolve()
  f.seeded.resolve()
  await f.invoke('spaces.list')
  const settings = await f.invoke('app.getSettings', event)
  assert.equal(settings.result.aiAccess, false)
  assert.doesNotMatch(JSON.stringify(settings), /old-key|mcpClients|mcpToken|mcpSpaces|mcpWriteMode/)
  assert.equal((await f.invoke('privacy.set', undefined, { private: false })).ok, false)
  assert.equal((await f.invoke('app.mcpClient', undefined, { action: 'copy', client: 'Claude' })).ok, false)
  const denied = await f.invoke('ai.run', event, {
    spaceId: 'space',
    noteId: 'private',
    text: 'confidential selection'
  })
  assert.equal(denied.error.code, 'ACCESS_DENIED')
  assert.deepEqual(aiRequests, [])
  const offered = [
    { id: 'allowed', name: 'Open' },
    { id: 'private', name: 'Hidden' }
  ]
  const success = await f.invoke('ai.run', event, {
    spaceId: 'space',
    noteId: 'public',
    text: 'Plan',
    folders: offered
  })
  assert.equal(success.ok, true)
  assert.equal(JSON.stringify(aiRequests), JSON.stringify([['ai.run', { text: 'Plan', folders: offered.slice(0, 1) }]]))
}
console.log('PASS private selections, folder suggestions and AI access migration')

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
  await f.invoke('app.flushed', undefined, { unsaved: false })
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

// Windows can end the session without emitting before-quit.
{
  const f = boot({ windows: true, update: 'install' })
  f.opened.resolve()
  f.seeded.resolve()
  await f.invoke('spaces.list')
  assert.equal((await f.invoke('app.update.status')).result.state, 'ready')
  assert.equal(f.window.emit('session-end'), true, 'Windows session-end has a quit handler')
  assert.equal(f.window.emit('session-end'), true)
  let prevented = false
  f.app.emit('before-quit', { preventDefault: () => (prevented = true) })
  assert.ok(prevented, 'before-quit waits for session cleanup already in progress')
  const flushes = f.sent.filter(([channel, event]) => channel === 'peernotes:event' && event.name === 'app.flush')
  assert.equal(flushes.length, 1, 'only one renderer flush is requested')
  assert.deepEqual(f.lifecycle, [], 'the core stays open pending the flush acknowledgement')
  await f.invoke('app.flushed', undefined, { unsaved: false })
  await new Promise(setImmediate)
  assert.deepEqual(f.lifecycle, ['core.close', 'app.exit'])
  assert.deepEqual(f.timeouts.slice(-2), [500, 500], 'both shutdown waits are bounded')
}
console.log('PASS Windows session-end flushes and closes once')

{
  // A token typed for a restore reaches core's preview (which never saves it);
  // every other backup call still has the token stripped.
  const f = boot()
  f.opened.resolve()
  f.seeded.resolve()
  const ev = undefined
  await f.invoke('backup.restorePreview', ev, { repoUrl: 'https://github.com/o/r', token: 'tok' })
  await f.invoke('backup.setup', ev, { repoUrl: 'https://github.com/o/r', token: 'tok' })
  const byMethod = Object.fromEntries(f.calls)
  assert.equal(byMethod['backup.restorePreview'].token, 'tok')
  assert.equal('token' in byMethod['backup.setup'], false)
}
console.log('PASS restore preview keeps its one-time token; other backup calls drop it')

{
  // query-session-end holds the Windows shutdown while the same bounded save runs once.
  const f = boot({ windows: true })
  f.opened.resolve()
  f.seeded.resolve()
  await f.invoke('spaces.list')
  let held = 0
  f.window.emit('query-session-end', { preventDefault: () => held++ })
  f.window.emit('session-end', {})
  assert.equal(held, 1, 'shutdown is held while edits are saved')
  const flushes = f.sent.filter(([channel, event]) => channel === 'peernotes:event' && event.name === 'app.flush')
  assert.equal(flushes.length, 1, 'one renderer flush for both events')
  await f.invoke('app.flushed', undefined, { unsaved: false })
  await new Promise(setImmediate)
  assert.deepEqual(f.lifecycle, ['core.close', 'app.exit'])
}
console.log('PASS Windows query-session-end holds shutdown for one bounded save')

// Ordinary Quit (tray menu, app.quit) must not drop edits that failed to save.
async function bootToQuit(options) {
  const f = boot({ windows: true, ...options })
  f.opened.resolve()
  f.seeded.resolve()
  await f.invoke('spaces.list')
  f.window.webContents.emit('did-finish-load')
  return Object.assign(f, {
    quit: () => f.app.emit('before-quit', { preventDefault() {} }),
    flushed: async (unsaved) => {
      await f.invoke('app.flushed', undefined, { unsaved })
      await new Promise(setImmediate)
    },
    flushes: () => f.sent.filter(([, event]) => event.name === 'app.flush').length
  })
}

{
  const f = await bootToQuit()
  f.quit()
  await f.flushed(false)
  assert.deepEqual(f.lifecycle, ['core.close', 'app.exit'], 'a clean quit asks nothing')
  assert.equal(f.prompts.length, 0)
}

{
  // Keep open, then a later Quit: try again (still failing), then quit anyway.
  const f = await bootToQuit({ answers: ['Keep PeerNotes open', 'Try again', 'Quit anyway'] })
  f.quit()
  await f.flushed(true)
  assert.deepEqual(f.lifecycle, ['window.show'], 'the app stays open and shows why')
  assert.match(f.prompts[0].detail, /could not save your latest changes/)
  assert.equal(f.prompts[0].buttons[f.prompts[0].cancelId], 'Keep PeerNotes open', 'Escape never discards edits')
  assert.equal((await f.invoke('spaces.list')).ok, true, 'the backend is still open')
  f.window.emit('close', { preventDefault() {} })
  assert.equal(f.lifecycle.at(-1), 'window.hide', 'closing the window hides it again')

  f.quit()
  await f.flushed(true)
  assert.equal(f.flushes(), 3, 'Try again saves again')
  assert.equal(f.lifecycle.includes('core.close'), false)
  await f.flushed(true)
  assert.equal(f.prompts.length, 3)
  assert.deepEqual(f.lifecycle.slice(-2), ['core.close', 'app.exit'])
}

{
  const f = await bootToQuit({ answers: ['Try again'] })
  f.quit()
  await f.flushed(true)
  await f.flushed(false)
  assert.equal(f.prompts.length, 1)
  assert.deepEqual(f.lifecycle, ['window.show', 'core.close', 'app.exit'], 'a retry that works quits')
}

{
  // No answer from a loaded page is not proof that the edits are saved.
  const f = await bootToQuit({ fastTimers: true })
  f.quit()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(f.lifecycle, ['window.show'])
  assert.match(f.prompts[0].detail, /could not confirm/)
}

{
  // A failed save also stops "Restart to update", and the update stays ready.
  const f = await bootToQuit({ update: 'install', answers: ['Keep PeerNotes open'] })
  const installing = f.invoke('app.update.install')
  await new Promise(setImmediate)
  await f.flushed(true)
  assert.equal((await installing).result.state, 'ready')
  assert.deepEqual(f.lifecycle, ['window.show'])
}

{
  // OS shutdown never asks, and closes a question that is already open.
  const ending = await bootToQuit()
  ending.window.emit('session-end')
  await ending.flushed(true)
  assert.deepEqual(ending.lifecycle, ['core.close', 'app.exit'])
  assert.equal(ending.prompts.length, 0)

  const asking = await bootToQuit()
  asking.quit()
  await asking.flushed(true)
  assert.equal(asking.prompts.length, 1)
  asking.window.emit('query-session-end', { preventDefault() {} })
  await new Promise(setImmediate)
  assert.equal(asking.flushes(), 2, 'one last save attempt')
  await asking.flushed(true)
  assert.equal(asking.prompts.length, 1)
  assert.deepEqual(asking.lifecycle, ['window.show', 'core.close', 'app.exit'])
  assert.deepEqual(asking.timeouts.slice(-2), [500, 500], 'shutdown waits stay short')
}
console.log('PASS Quit keeps unsaved edits (rejected save, retry, timeout, update, OS shutdown)')

{
  const f = boot({ windows: true })
  const sender = f.window.webContents
  const event = { sender, senderFrame: sender.mainFrame }
  const request = { action: 'copy', format: 'md', name: 'Note', content: 'body' }
  assert.equal((await f.invoke('app.noteFile', undefined, request)).ok, false)
  assert.equal((await f.invoke('app.noteFile', { ...event, senderFrame: { ...sender.mainFrame } }, request)).ok, false)
  assert.equal((await f.invoke('app.noteFile', event, { ...request, format: 'zip' })).error.code, 'INVALID_INPUT')
  assert.equal((await f.invoke('app.showNoteFile', event, { path: 'arbitrary' })).error.code, 'INVALID_INPUT')
  assert.equal((await f.invoke('app.noteFile', event, request)).result.fileName, 'Note.md')
  assert.equal((await f.invoke('app.showNoteFile', event)).ok, true)
  assert.deepEqual(f.noteFiles, [request, 'reveal'])
  assert.equal(f.opens, 0, 'desktop file operations run without the engine')
}
console.log('PASS note-file IPC accepts only the main renderer and reveals a main-owned path')
