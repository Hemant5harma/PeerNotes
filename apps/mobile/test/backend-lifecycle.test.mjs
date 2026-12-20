import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { compileFunction } from 'node:vm'

// Run the actual hook with a mounted effect and fake React Native/worklet APIs.
const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8')
const hook = /^function useBackendLifecycle\(\) \{\r?\n[\s\S]*?^}/m.exec(app)?.[0]
assert.ok(hook, 'App defines useBackendLifecycle')

const refs = []
const calls = []
const AppState = {
  currentState: 'active',
  addEventListener(_event, onChange) {
    this.onChange = onChange
    return { remove() {} }
  }
}
let syncChanged
const deps = {
  useRef(value) {
    const ref = { current: value }
    refs.push(ref)
    return ref
  },
  useEffect(effect) {
    effect()
  },
  initBackgroundSync: async () => true,
  isBackgroundSyncEnabled: () => true,
  onBackgroundSyncEnabledChanged(onChange) {
    syncChanged = onChange
    return () => {}
  },
  AppState,
  flushAll: async () => calls.push('flush'),
  backend: {
    suspend: async () => calls.push('suspend'),
    resume: async () => calls.push('resume'),
    worklet: {}
  }
}
compileFunction(stripTypeScriptTypes(`${hook}\nuseBackendLifecycle()`), Object.keys(deps))(...Object.values(deps))

async function changeAppState(state) {
  AppState.currentState = state
  AppState.onChange(state)
  await refs[0].current
}

syncChanged(false)
await refs[0].current
assert.deepEqual(calls, [], 'pausing while active leaves sync running')

syncChanged(true)
await changeAppState('background')
assert.deepEqual(calls, ['flush'], 'background sync keeps the worklet running')

syncChanged(false)
await refs[0].current
assert.deepEqual(calls, ['flush', 'flush', 'suspend'], 'pausing in the background flushes and suspends')

await changeAppState('active')
assert.deepEqual(calls.slice(3), ['resume'], 'returning to the app resumes sync')

const source = readFileSync(new URL('../src/backend.ts', import.meta.url), 'utf8')
  .replace(/^import .*$/gm, '')
  .replace(/^export /gm, '')
const makeBackend = compileFunction(`${stripTypeScriptTypes(source)}\nreturn new Backend()`, [
  'Worklet',
  'bundle',
  'createDecoder',
  'encode',
  'setTimeout'
])

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let lastTimer
  class Worklet {
    IPC = new EventEmitter()
    requests = []
    suspended = false

    constructor() {
      this.IPC.write = (request) => this.requests.push(request)
    }

    start() {}
    terminate() {
      this.IPC.emit('close')
    }
    suspend() {
      this.suspended = true
    }
    resume() {
      this.suspended = false
    }
    reply(request = this.requests.at(-1), response = { ok: true }) {
      this.IPC.emit('data', { t: 'res', id: request.id, ...response })
    }
  }
  const backend = makeBackend(
    Worklet,
    '',
    (decode) => decode,
    (message) => message,
    (fn, ms) => {
      lastTimer = fn
      return setTimeout(fn, ms)
    }
  )
  const health = []
  backend.on('backend-unhealthy', () => health.push('unhealthy'))
  backend.on('backend-recovered', () => health.push('recovered'))
  return {
    backend,
    health,
    lastTimer: () => lastTimer,
    tick: (ms) => t.mock.timers.tick(ms),
    async start() {
      const starting = backend.start('/notes')
      const worklet = backend.worklet
      worklet.reply()
      await starting
      return worklet
    }
  }
}

test('a slow RPC rejects while an answered probe keeps the worklet healthy', async (t) => {
  const { backend, health, tick, start } = setup(t)
  const worklet = await start()
  const slow = assert.rejects(backend.call('notes.update'), /did not respond/)
  tick(15000)
  await slow
  assert.equal(worklet.requests.at(-1).method, 'backup.status')
  assert.equal(backend.unhealthy, false)
  worklet.reply(undefined, { ok: false, error: { code: 'NOT_READY' } })
  const next = backend.call('spaces.list')
  worklet.reply(undefined, { ok: true, result: [] })
  assert.deepEqual(await next, [])
  tick(5000)
  assert.deepEqual(health, [])
})

test('only one probe runs and a late response recovers after it times out', async (t) => {
  const { backend, health, tick, start } = setup(t)
  const worklet = await start()
  const first = assert.rejects(backend.call('notes.update'), /did not respond/)
  const slowRequest = worklet.requests.at(-1)
  const second = assert.rejects(backend.call('spaces.list'), /did not respond/)
  tick(15000)
  await Promise.all([first, second])
  assert.equal(worklet.requests.filter(({ method }) => method === 'backup.status').length, 1)
  assert.deepEqual(health, [])
  tick(5000)
  assert.equal(backend.unhealthy, true)
  assert.deepEqual(health, ['unhealthy'])
  worklet.reply(slowRequest)
  assert.equal(backend.unhealthy, false)
  assert.deepEqual(health, ['unhealthy', 'recovered'])
})

test('events prove liveness during and after a probe, but cannot repair lost IPC', async (t) => {
  const { backend, health, tick, start } = setup(t)
  const worklet = await start()
  const event = { t: 'evt', name: 'spaces.changed' }
  const first = assert.rejects(backend.call('spaces.list'), /did not respond/)
  tick(15000)
  worklet.IPC.emit('data', event)
  tick(5000)
  await first
  assert.deepEqual(health, [])

  const second = assert.rejects(backend.call('spaces.list'), /did not respond/)
  tick(15000)
  tick(5000)
  await second
  worklet.IPC.emit('data', event)
  assert.deepEqual(health, ['unhealthy', 'recovered'])

  const pending = assert.rejects(backend.call('spaces.list'), /connection closed/)
  worklet.IPC.emit('close')
  await pending
  worklet.IPC.emit('data', event)
  assert.equal(backend.unhealthy, true)
  const restarting = backend.restart()
  worklet.IPC.emit('error', new Error('stale IPC'))
  backend.worklet.reply()
  await restarting
  assert.equal(backend.unhealthy, false)
  assert.deepEqual(health, ['unhealthy', 'recovered', 'unhealthy', 'recovered'])
})

test('short deadlines and time spent suspended do not count against engine health', async (t) => {
  const { backend, health, lastTimer, tick, start } = setup(t)
  const worklet = await start()
  const short = assert.rejects(backend.call('spaces.list', {}, { timeoutMs: 1000 }), /did not respond/)
  tick(1000)
  await short

  const save = backend.call('notes.update')
  const saveRequest = worklet.requests.at(-1)
  const queuedTimeout = lastTimer()
  const suspending = backend.suspend()
  assert.equal(worklet.requests.at(-1).method, 'app.suspend')
  tick(3000)
  await suspending
  assert.equal(worklet.suspended, true)
  const during = assert.rejects(backend.call('spaces.list'), /did not respond/)
  tick(120000)
  assert.deepEqual(health, [])

  const resuming = backend.resume()
  assert.equal(worklet.suspended, false)
  assert.equal(worklet.requests.at(-1).method, 'app.resume')
  worklet.reply()
  await resuming
  queuedTimeout()
  worklet.reply(saveRequest)
  await save
  tick(15000)
  await during
  assert.equal(
    worklet.requests.some(({ method }) => method === 'backup.status'),
    false
  )
  assert.deepEqual(health, [])
})

test('the latest network report waits for init, resume and restart', async (t) => {
  const { backend, tick } = setup(t)
  const offline = { online: false, expensive: false }
  const metered = { online: true, expensive: true }
  backend.networkChanged(offline)
  const starting = backend.start('/notes')
  const worklet = backend.worklet
  backend.networkChanged(metered)
  tick(15000)
  assert.deepEqual(
    worklet.requests.map(({ method }) => method),
    ['app.init']
  )
  worklet.reply()
  await starting
  const reports = () =>
    worklet.requests.filter(({ method }) => method === 'app.networkChanged').map(({ params }) => params)
  assert.deepEqual(reports(), [metered])
  worklet.reply()

  const suspending = backend.suspend()
  backend.networkChanged(offline)
  assert.deepEqual(reports(), [metered])
  worklet.reply()
  await suspending
  backend.networkChanged(metered)
  const resuming = backend.resume()
  backend.networkChanged(offline)
  assert.deepEqual(reports(), [metered])
  worklet.reply()
  await resuming
  assert.deepEqual(reports(), [metered, offline])
  worklet.reply()

  const restarting = backend.restart()
  const fresh = backend.worklet
  assert.deepEqual(
    fresh.requests.map(({ method }) => method),
    ['app.init']
  )
  fresh.reply()
  await restarting
  assert.equal(fresh.requests.at(-1).method, 'app.networkChanged')
  assert.deepEqual(fresh.requests.at(-1).params, offline)
  fresh.reply()
})

test('a failed init leaves restart available for Starting', async (t) => {
  const { backend } = setup(t)
  const failed = assert.rejects(backend.start('/notes'), /failed to start/)
  backend.worklet.reply(undefined, { ok: false, error: { message: 'Backend failed to start' } })
  await failed
  const retry = backend.restart()
  backend.worklet.reply()
  await retry
  await backend.start('/notes')
  assert.deepEqual(
    backend.worklet.requests.map(({ method }) => method),
    ['app.init']
  )
})
