import assert from 'node:assert/strict'
import { test } from 'node:test'
import { component, find, flush, text } from './component-harness.mjs'

const theme = { colors: {}, sync: { red: '#f00' } }
const common = {
  'react-native': {
    ActivityIndicator: 'ActivityIndicator',
    FlatList: 'FlatList',
    Text: 'Text',
    TextInput: 'TextInput',
    TouchableOpacity: 'TouchableOpacity',
    View: 'View',
    StyleSheet: { create: (styles) => styles, hairlineWidth: 1 }
  },
  'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
  '../theme': { useTheme: () => theme }
}

function searchScreen(spaceIds) {
  const calls = []
  const pending = []
  const timers = []
  const screen = component('../src/screens/Search.tsx', {
    ...common,
    '../nav': { useNav: () => ({ current: { name: 'search' } }) },
    '../format': { formatRelativeTime: String },
    '../screenMemory': { getLastSearchQuery: () => '', setLastSearchQuery: () => {} },
    '../api': {
      call: async (method, params) => {
        calls.push([method, params])
        if (method === 'spaces.list') return spaceIds.map((spaceId) => ({ spaceId, name: spaceId }))
        const response = Promise.withResolvers()
        pending.push({ method, ...params, ...response })
        return response.promise
      }
    },
    setTimeout: (fn, delay) => {
      assert.equal(delay, 350)
      return timers.push(fn)
    }
  })
  screen.render()
  const cleanups = screen.effects()
  return {
    calls,
    changeQuery: (value) => find(screen.render(), (node) => node.type === 'TextInput').props.onChangeText(value),
    runDebounce: () => {
      screen.render()
      cleanups.push(...screen.effects())
      assert.equal(timers.length, 1)
      timers.shift()()
    },
    response: (method, spaceId, query) => {
      const index = pending.findIndex((p) => p.method === method && p.spaceId === spaceId && p.query === query)
      assert.notEqual(index, -1, `Expected ${method} for ${spaceId}`)
      const [response] = pending.splice(index, 1)
      return response
    },
    results: () => find(screen.render(), (node) => node.type === 'FlatList').props.data,
    unmount: () => cleanups.forEach((cleanup) => cleanup())
  }
}

const queryCall = (spaceId, query) => ['search.query', { spaceId, query }]
const listCall = (spaceId) => ['notes.list', { spaceId }]
const note = (noteId, name, updatedAt, deleted = false) => ({ noteId, name, updatedAt, deleted })

test('search queries spaces concurrently and lists summaries once per space with hits', async () => {
  const search = searchScreen(['A', 'B', 'C', 'D'])
  await flush()
  search.changeQuery('  match  ')
  assert.deepEqual(search.calls, [['spaces.list', {}]])
  search.runDebounce()
  const queries = ['A', 'B', 'C', 'D'].map((spaceId) => queryCall(spaceId, 'match'))
  assert.deepEqual(search.calls.slice(1), queries)

  search.response('search.query', 'D', 'match').resolve({ noteIds: ['removed-space-note'] })
  await flush()
  assert.deepEqual(search.calls.slice(1), [...queries, listCall('D')])
  search.response('search.query', 'B', 'match').resolve({ noteIds: ['same-id'] })
  search.response('search.query', 'C', 'match').resolve({ noteIds: [] })
  search.response('search.query', 'A', 'match').resolve({ noteIds: ['same-id', 'empty', 'deleted', 'missing'] })
  await flush()
  assert.deepEqual(search.calls.slice(1), [...queries, listCall('D'), listCall('B'), listCall('A')])
  search.response('notes.list', 'D').reject(new Error('Space was removed'))
  search.response('notes.list', 'B').resolve([note('same-id', 'In B', 20)])
  search
    .response('notes.list', 'A')
    .resolve([
      { ...note('empty', '', 30), excerpt: '' },
      note('same-id', 'Legacy note in A', 20),
      note('deleted', 'Deleted', 40, true),
      note('unmatched', 'Unmatched', 50)
    ])
  await flush()
  assert.deepEqual(
    search.results().map(({ spaceId, noteId, name }) => [spaceId, noteId, name]),
    [
      ['A', 'empty', ''],
      ['A', 'same-id', 'Legacy note in A'],
      ['B', 'same-id', 'In B']
    ]
  )
})

test('typing stops stale follow-up RPCs and late summaries cannot replace newer results', async () => {
  const search = searchScreen(['A', 'B', 'C'])
  await flush()
  search.changeQuery('old')
  search.runDebounce()
  search.response('search.query', 'A', 'old').resolve({ noteIds: ['old'] })
  await flush()
  const oldSummary = search.response('notes.list', 'A')
  search.changeQuery('new')
  const before = search.calls.length
  search.response('search.query', 'B', 'old').resolve({ noteIds: ['stale'] })
  await flush()
  assert.equal(search.calls.length, before, 'typing invalidates the old run before the next debounce')

  search.runDebounce()
  assert.deepEqual(search.calls.slice(before), [queryCall('A', 'new'), queryCall('B', 'new')])
  search.response('search.query', 'C', 'old').resolve({ noteIds: ['stale'] })
  await flush()
  assert.deepEqual(search.calls.slice(before), [queryCall('A', 'new'), queryCall('B', 'new'), queryCall('C', 'new')])
  search.response('search.query', 'C', 'new').resolve({ noteIds: [] })
  search.response('search.query', 'B', 'new').resolve({ noteIds: [] })
  search.response('search.query', 'A', 'new').resolve({ noteIds: ['new'] })
  await flush()
  search.response('notes.list', 'A').resolve([note('new', 'New', 1)])
  await flush()
  assert.deepEqual(
    search.results().map(({ noteId }) => noteId),
    ['new']
  )
  oldSummary.resolve([note('old', 'Old', 2)])
  await flush()
  assert.deepEqual(
    search.results().map(({ noteId }) => noteId),
    ['new']
  )
})

test('unmount during search prevents follow-up RPCs and result publication', async () => {
  const search = searchScreen(['A', 'B'])
  await flush()
  search.changeQuery('match')
  search.runDebounce()
  search.response('search.query', 'A', 'match').resolve({ noteIds: ['a'] })
  await flush()
  search.unmount()
  const before = search.calls.length
  search.response('search.query', 'B', 'match').resolve({ noteIds: ['b'] })
  search.response('notes.list', 'A').resolve([note('a', 'A', 1)])
  await flush()
  assert.equal(search.calls.length, before)
  assert.deepEqual(search.results(), [])
})

const ready = { account: { state: 'ready' }, displayName: '' }

function startingScreen({
  start = async () => {},
  loadSelectedSpace = async () => null,
  readAccount = async () => ready,
  isOnboarded = async () => false,
  markOnboarded = async () => {}
} = {}) {
  const calls = []
  const routes = []
  const nav = { reset: (...args) => routes.push(args) }
  const screen = component('../src/screens/Starting.tsx', {
    ...common,
    'expo-clipboard': {},
    '../account': { isOnboarded, markOnboarded },
    '../nav': { useNav: () => nav },
    '../selectedSpace': { loadSelectedSpace },
    '../storage': { getStorageDir: () => '/peernotes' },
    '../api': {
      ApiError: class extends Error {},
      backend: { start, on: () => () => {} },
      call: async (method, params) => {
        calls.push([method, params])
        return method === 'account.status' ? readAccount() : []
      }
    }
  })
  screen.render()
  screen.effects()
  return { ...screen, calls, routes }
}

test('startup overlaps the selected-space read and uses one RPC, then routes before the marker write finishes', async () => {
  const backend = Promise.withResolvers()
  const selected = Promise.withResolvers()
  const marker = Promise.withResolvers()
  const started = []
  const screen = startingScreen({
    start: (dir) => {
      started.push(dir)
      return backend.promise
    },
    loadSelectedSpace: () => {
      started.push('selected-space')
      return selected.promise
    },
    readAccount: async () => ({ ...ready, displayName: 'Sam' }),
    markOnboarded: () => {
      started.push('marker')
      return marker.promise
    }
  })
  assert.deepEqual(started, ['/peernotes', 'selected-space'])
  assert.deepEqual(screen.calls, [])
  backend.resolve()
  await flush()
  assert.deepEqual(screen.calls, [])
  assert.deepEqual(screen.routes, [])
  selected.resolve('remembered')
  await flush()
  assert.deepEqual(screen.calls, [['account.status', {}]])
  assert.deepEqual(screen.routes, [['home']])
  assert.deepEqual(started, ['/peernotes', 'selected-space', 'marker'])
  marker.resolve()
})

test('startup preserves first-run, previously onboarded, and pending-restore routing', async () => {
  const firstRun = startingScreen()
  const onboarded = startingScreen({ isOnboarded: async () => true })
  const pending = startingScreen({
    readAccount: async () => ({ ...ready, account: { state: 'waiting-for-devices' } })
  })
  await flush()
  assert.deepEqual(firstRun.routes, [['onboarding']])
  assert.deepEqual(onboarded.routes, [['home']])
  assert.deepEqual(pending.routes, [['onboarding', { step: 'waiting' }]])
})

test('startup still shows backend startup and readiness failures', async () => {
  const fail = async () => {
    throw new Error('Backend unavailable')
  }
  const startFailure = startingScreen({ start: fail })
  const accountFailure = startingScreen({ readAccount: fail })
  await flush()
  for (const screen of [startFailure, accountFailure]) {
    assert.deepEqual(screen.routes, [])
    assert.match(text(screen.render()), /couldn't start its sync engine.*Backend unavailable/)
  }
  assert.deepEqual(startFailure.calls, [])
  assert.deepEqual(accountFailure.calls, [['account.status', {}]])
})
