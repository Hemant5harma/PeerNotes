import assert from 'node:assert/strict'
import { test } from 'node:test'
import { component, find, flush, text } from './component-harness.mjs'
import { folderTrail, indexFolderTree } from '../src/folderTree.ts'

const theme = { colors: { onAccent: 'on-accent' }, sync: { red: '#f00' } }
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

function searchScreen(spaceIds, folders = {}) {
  const calls = []
  const pending = []
  const timers = []
  const routes = []
  let back
  let selectedSpaceId = spaceIds[0]
  const screen = component('../src/screens/Search.tsx', {
    ...common,
    'react-native': { ...common['react-native'], ScrollView: 'ScrollView' },
    'lucide-react-native': {},
    '../folderTree': { folderTrail, indexFolderTree },
    '../selectedSpace': { getSelectedSpace: () => selectedSpaceId },
    '../nav': {
      useBackHandler: (handler) => {
        back = handler
      },
      useNav: () => ({ current: { name: 'search' }, push: (...args) => routes.push(args) })
    },
    '../screenMemory': { getLastSearchQuery: () => '', setLastSearchQuery: () => {}, resetScrollApplied() {} },
    '../api': {
      call: async (method, params) => {
        calls.push([method, params])
        if (method === 'spaces.list') return spaceIds.map((spaceId) => ({ spaceId, name: spaceId }))
        if (method === 'folders.list') return folders[params.spaceId] ?? []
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
    routes,
    back: () => back(),
    selectSpace: (spaceId) => {
      selectedSpaceId = spaceId
    },
    render: screen.render,
    commit: () => {
      screen.render()
      cleanups.push(...screen.effects())
    },
    press: (label) => find(screen.render(), (node) => node.props?.accessibilityLabel === label).props.onPress(),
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
    listProps: () => find(screen.render(), (node) => node.type === 'FlatList').props,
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
  assert.match(text(search.listProps().ListHeaderComponent), /Couldn’t search D/)
  assert.deepEqual(
    search.results().map(({ spaceId, noteId, name }) => [spaceId, noteId, name]),
    [
      ['A', 'empty', ''],
      ['A', 'same-id', 'Legacy note in A'],
      ['B', 'same-id', 'In B']
    ]
  )
})

test('a failed query shows Retry and a successful empty retry shows zero results', async () => {
  const search = searchScreen(['A'])
  await flush()
  search.changeQuery('ferry')
  search.runDebounce()
  search.response('search.query', 'A', 'ferry').reject(new Error('Search unavailable'))
  await flush()
  const { ListHeaderComponent, ListEmptyComponent } = search.listProps()
  assert.match(text(ListHeaderComponent), /Couldn’t search A/)
  assert.equal(ListEmptyComponent, undefined)
  const retry = find(ListHeaderComponent, (node) => node.props?.accessibilityLabel === 'Retry search')
  assert.ok(retry.props.style.minHeight >= 48 && retry.props.style.minWidth >= 48)
  retry.props.onPress()
  search.runDebounce()
  search.response('search.query', 'A', 'ferry').resolve({ noteIds: [] })
  await flush()
  assert.match(text(search.listProps().ListHeaderComponent), /0 results/)
  assert.match(text(search.listProps().ListEmptyComponent), /No notes match/)
})

test('This space clears a folder from another space', async () => {
  const search = searchScreen(['A', 'B'], {
    B: [{ folderId: 'travel', name: 'Travel', parentId: null, deleted: false }]
  })
  await flush()
  search.press('Folder')
  search.commit()
  await flush()
  search.press('B › Travel')
  assert.match(text(search.render()), /B › Travel/)
  search.press('Search scope, All spaces')
  search.press('This space')
  const folder = find(search.render(), (node) => node.props?.accessibilityLabel === 'Folder')
  assert.equal(folder.props.accessibilityState.selected, false)
  assert.doesNotMatch(text(search.render()), /B › Travel/)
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

test('search intersects folder, pinned, recent and current space filters using batched summaries', async () => {
  const folder = (folderId, name, parentId = null) => ({ folderId, name, parentId, deleted: false })
  const search = searchScreen(['A', 'B'], {
    A: [folder('travel', 'Travel'), folder('portugal', 'Portugal', 'travel')],
    B: [folder('portugal', 'Another Portugal')]
  })
  await flush()
  search.changeQuery('ferry')
  search.runDebounce()
  const now = Date.now()
  const current = { ...note('hit', 'Ferry timetable', now), pinned: true, folderId: 'portugal', excerpt: 'First ferry' }
  search.response('search.query', 'A', 'ferry').resolve({ noteIds: ['hit', 'unpinned', 'old', 'elsewhere'] })
  search.response('search.query', 'B', 'ferry').resolve({ noteIds: ['hit'] })
  await flush()
  search
    .response('notes.list', 'A')
    .resolve([
      current,
      { ...current, noteId: 'unpinned', pinned: false },
      { ...current, noteId: 'old', updatedAt: now - 8 * 24 * 60 * 60 * 1000 },
      { ...current, noteId: 'elsewhere', folderId: 'travel' }
    ])
  search.response('notes.list', 'B').resolve([current])
  await flush()

  assert.equal(search.results()[0].path, 'A › Travel › Portugal')
  assert.equal(search.results()[0].excerpt, 'First ferry')
  assert.equal(search.calls.filter(([method]) => method === 'folders.list').length, 2)
  assert.ok(search.calls.every(([method]) => method !== 'notes.get'))

  search.press('Search scope, All spaces')
  search.render()
  assert.equal(search.back(), true)
  search.render()
  assert.equal(search.back(), false)
  search.press('Folder')
  search.commit()
  await flush()
  search.press('A › Travel › Portugal')
  search.commit()
  search.press('Pinned')
  search.press('Edited recently')
  assert.deepEqual(
    search.results().map(({ noteId }) => noteId),
    ['hit']
  )
  for (const filter of ['Folder', 'Pinned', 'Edited recently']) {
    const chip = find(search.render(), (node) => node.props?.accessibilityLabel === filter)
    assert.equal(chip.props.accessibilityState.selected, true)
  }

  search.press('Search scope, All spaces')
  search.press('This space')
  const before = search.calls.length
  search.runDebounce()
  assert.deepEqual(search.calls.slice(before), [queryCall('A', 'ferry')])
  search.response('search.query', 'A', 'ferry').resolve({ noteIds: ['hit'] })
  await flush()
  search.response('notes.list', 'A').resolve([current])
  await flush()

  const list = find(search.render(), (node) => node.type === 'FlatList')
  const row = list.props.renderItem({ item: search.results()[0] })
  const control = row.type(row.props)
  assert.equal(
    text(find(control, (node) => node.props?.style?.fontWeight === '600' && text(node) === 'Ferry')),
    'Ferry'
  )
  control.props.onPress()
  search.response('notes.get', 'A', 'ferry').resolve({ matchLine: 3 })
  await flush()
  assert.deepEqual(search.routes, [['editor', { spaceId: 'A', noteId: 'hit', scrollTo: 3 }]])
  control.props.onPress()
  search.response('notes.get', 'A', 'ferry').resolve({})
  await flush()
  assert.deepEqual(search.routes.at(-1), ['editor', { spaceId: 'A', noteId: 'hit' }])
  search.press('Clear search')
  assert.match(text(search.render()), /Recent searches.*ferry/)
  search.press('Search for ferry')
  assert.equal(find(search.render(), (node) => node.type === 'TextInput').props.value, 'ferry')
})

test('changing the current space clears the retained Search folder filter', async () => {
  const travel = { folderId: 'travel', name: 'Travel', parentId: null, deleted: false }
  const search = searchScreen(['Family', 'Personal'], { Family: [travel] })
  await flush()
  search.press('Search scope, All spaces')
  search.press('This space')
  search.press('Folder')
  search.commit()
  await flush()
  search.press('Family › Travel')
  assert.match(text(search.render()), /Family › Travel/)

  search.selectSpace('Personal')
  search.commit()
  const folder = find(search.render(), (node) => node.props?.accessibilityLabel === 'Folder')
  assert.equal(folder.props.accessibilityState.selected, false)
  assert.doesNotMatch(text(search.render()), /Family › Travel/)
  const callIndex = search.calls.length
  search.changeQuery('ferry')
  search.runDebounce()
  assert.deepEqual(search.calls.slice(callIndex), [queryCall('Personal', 'ferry')])
  search.response('search.query', 'Personal', 'ferry').resolve({ noteIds: ['ferry'] })
  await flush()
  search.response('notes.list', 'Personal').resolve([note('ferry', 'Ferry', Date.now())])
  await flush()
  assert.deepEqual(
    search.results().map(({ noteId }) => noteId),
    ['ferry']
  )
})

const ready = { account: { state: 'ready' }, displayName: '' }

test('startup restart uses the theme foreground for its accent button', async () => {
  const screen = startingScreen({
    start: async () => {
      throw new Error('Backend failed')
    }
  })
  await flush()
  const restart = find(screen.render(), (node) => node.props?.accessibilityLabel === 'Restart')
  assert.ok(restart.props.style[0].minHeight >= 48 && restart.props.style[0].minWidth >= 48)
  assert.equal(find(restart, (node) => node.type === 'Text').props.style.color, theme.colors.onAccent)
})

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
