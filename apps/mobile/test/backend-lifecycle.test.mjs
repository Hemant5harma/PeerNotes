import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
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
    call: async (method) => calls.push(method),
    worklet: {
      suspend: () => calls.push('worklet.suspend'),
      resume: () => calls.push('worklet.resume')
    }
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
assert.deepEqual(
  calls,
  ['flush', 'flush', 'app.suspend', 'worklet.suspend'],
  'pausing in the background flushes and suspends'
)

await changeAppState('active')
assert.deepEqual(calls.slice(4), ['worklet.resume', 'app.resume'], 'returning to the app resumes sync')

console.log('backend-lifecycle.test: ok')
