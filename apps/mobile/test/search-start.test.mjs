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

function searchScreen(spaceIds, folders = {}, params = {}) {
  const calls = []
  const pending = []
  const timers = []
  const routes = []
  let back
  let selectedSpaceId = spaceIds[0]
  const current = { name: 'search', params }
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
      useNav: () => ({ current, push: (name, params) => routes.push([name, params]) })
    },
    '../screenMemory': { getLastSearchQuery: () => '', setLastSearchQuery: () => {}, resetScrollApplied() {} },
    '../api': {
      call: async (method, params) => {
        calls.push([method, params])
        if (method === 'spaces.list') return spaceIds.map((spaceId) => ({ spaceId, name: spaceId }))
        if (method === 'folders.list') return folders[params.spaceId] ?? []
        if (method === 'search.build') return { count: 0 }
        const response = Promise.withResolvers()
        pending.push({ method, ...params, ...response })
        return response.promise
      }
    },
    setTimeout: (fn, delay) => {
      assert.equal(delay, 150)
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

const queryCall = (spaceId, query) => ['search.query', { spaceId, query, details: true }]
const warmCall = (spaceId) => ['search.build', { spaceId, warm: true }]
const note = (noteId, name, updatedAt) => ({ noteId, name, updatedAt })

test('search warms the scope, publishes each space as it answers and keeps displayed rows in place', async () => {
  const search = searchScreen(['A', 'B', 'C'])
  await flush()
  search.commit()
  assert.deepEqual(search.calls, [['spaces.list', {}], ...['A', 'B', 'C'].map(warmCall)])
  assert.equal(find(search.render(), (node) => node.type === 'TextInput').props.autoFocus, true)
  search.changeQuery('  match  ')
  const before = search.calls.length
  search.runDebounce()
  const queries = ['A', 'B', 'C'].map((spaceId) => queryCall(spaceId, 'match'))
  assert.deepEqual(search.calls.slice(before), queries)

  search.response('search.query', 'B', 'match').resolve({ hits: [note('same-id', 'In B', 20)] })
  await flush()
  assert.deepEqual(
    search.results().map(({ spaceId }) => spaceId),
    ['B']
  )
  assert.ok(search.listProps().ListFooterComponent)
  search.response('search.query', 'C', 'match').reject(new Error('Space was removed'))
  search.response('search.query', 'A', 'match').resolve({
    hits: [note('same-id', 'In A', 21), note('empty', '', 30)]
  })
  await flush()
  assert.deepEqual(search.calls.slice(before), queries)
  assert.equal(search.listProps().ListFooterComponent, undefined)
  assert.match(text(search.listProps().ListHeaderComponent), /Couldn’t search C/)
  assert.deepEqual(
    search.results().map(({ spaceId, noteId, name }) => [spaceId, noteId, name]),
    [
      ['B', 'same-id', 'In B'],
      ['A', 'empty', ''],
      ['A', 'same-id', 'In A']
    ]
  )
})

test('a route query searches its space with the keyboard closed', async () => {
  const search = searchScreen(['A', 'B'], {}, { query: '#travel', spaceId: 'B' })
  const input = find(search.render(), (node) => node.type === 'TextInput')
  assert.equal(input.props.value, '#travel')
  assert.equal(input.props.autoFocus, false)
  await flush()
  search.runDebounce()
  assert.deepEqual(search.calls, [['spaces.list', {}], warmCall('B'), queryCall('B', '#travel')])
  const scope = find(search.render(), (node) => node.props?.accessibilityLabel === 'Search scope, This space')
  assert.equal(scope.props.disabled, true)
  search.response('search.query', 'B', '#travel').resolve({ hits: [note('travel', 'Travel', 1)] })
  await flush()
  assert.deepEqual(
    search.results().map(({ spaceId, noteId }) => [spaceId, noteId]),
    [['B', 'travel']]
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
  search.response('search.query', 'A', 'ferry').resolve({ hits: [] })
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

test('typing drops stale results and only the newest query waits for a busy space', async () => {
  const search = searchScreen(['A', 'B', 'C'])
  await flush()
  search.commit()
  search.changeQuery('old')
  search.runDebounce()
  search.response('search.query', 'A', 'old').resolve({ hits: [note('old', 'Old', 1)] })
  await flush()
  assert.deepEqual(
    search.results().map(({ noteId }) => noteId),
    ['old']
  )
  search.changeQuery('new')
  const before = search.calls.length
  search.response('search.query', 'B', 'old').resolve({ hits: [note('stale', 'Stale', 2)] })
  await flush()
  assert.equal(search.calls.length, before, 'typing invalidates the old run before the next debounce')
  assert.deepEqual(search.results(), [])

  search.runDebounce()
  assert.deepEqual(search.calls.slice(before), [queryCall('A', 'new'), queryCall('B', 'new')])
  search.changeQuery('newest')
  search.runDebounce()
  assert.equal(search.calls.length, before + 2)
  search.response('search.query', 'C', 'old').resolve({ hits: [note('stale', 'Stale', 2)] })
  await flush()
  assert.deepEqual(search.calls.slice(before), [queryCall('A', 'new'), queryCall('B', 'new'), queryCall('C', 'newest')])
  search.response('search.query', 'C', 'newest').resolve({ hits: [note('newest', 'Newest', 1)] })
  search.response('search.query', 'A', 'new').resolve({ hits: [note('superseded', 'Superseded', 2)] })
  search.response('search.query', 'B', 'new').reject(new Error('Superseded'))
  await flush()
  search.response('search.query', 'A', 'newest').resolve({ hits: [] })
  search.response('search.query', 'B', 'newest').resolve({ hits: [] })
  await flush()
  assert.deepEqual(
    search.results().map(({ noteId }) => noteId),
    ['newest']
  )
  assert.doesNotMatch(text(search.listProps().ListHeaderComponent), /Couldn’t search/)
})

test('unmount during search prevents follow-up RPCs and result publication', async () => {
  const search = searchScreen(['A', 'B'])
  await flush()
  search.changeQuery('match')
  search.runDebounce()
  search.unmount()
  const before = search.calls.length
  search.response('search.query', 'A', 'match').resolve({ hits: [note('a', 'A', 1)] })
  search.response('search.query', 'B', 'match').resolve({ hits: [{ ...note('b', 'B', 1), folderId: 'folder' }] })
  await flush()
  assert.equal(search.calls.length, before)
  assert.deepEqual(search.results(), [])
})

test('search intersects filters, marks the matching line and opens a note without fetching it', async () => {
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
  search.response('search.query', 'A', 'ferry').resolve({
    hits: [
      current,
      { ...current, noteId: 'unpinned', pinned: false },
      { ...current, noteId: 'old', updatedAt: now - 8 * 24 * 60 * 60 * 1000 },
      { ...current, noteId: 'elsewhere', folderId: 'travel' }
    ]
  })
  search.response('search.query', 'B', 'ferry').resolve({ hits: [current] })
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
  assert.deepEqual(search.calls.slice(before), [warmCall('A'), queryCall('A', 'ferry')])
  search.response('search.query', 'A', 'ferry').resolve({
    hits: [{ ...current, snippet: { text: 'Later FERRY home', ranges: [[6, 11]], matchLine: 3 } }]
  })
  await flush()

  const list = find(search.render(), (node) => node.type === 'FlatList')
  const row = list.props.renderItem({ item: search.results()[0] })
  const control = row.type(row.props)
  assert.equal(
    text(find(control, (node) => node.props?.style?.fontWeight === '600' && text(node) === 'FERRY')),
    'FERRY'
  )
  assert.match(control.props.accessibilityLabel, /Later FERRY home/)
  assert.doesNotMatch(text(control), /First ferry/)
  control.props.onPress()
  assert.deepEqual(search.routes, [['editor', { spaceId: 'A', noteId: 'hit', scrollTo: 3 }]])
  const fallback = list.props.renderItem({ item: { ...search.results()[0], snippet: undefined } })
  const fallbackControl = fallback.type(fallback.props)
  assert.match(text(fallbackControl), /First ferry/)
  fallbackControl.props.onPress()
  assert.deepEqual(search.routes.at(-1), ['editor', { spaceId: 'A', noteId: 'hit' }])
  assert.ok(search.calls.every(([method]) => method !== 'notes.get'))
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
  search.response('search.query', 'Personal', 'ferry').resolve({ hits: [note('ferry', 'Ferry', Date.now())] })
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
