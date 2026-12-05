// Pure-logic tests for the Home list builder (redesign 8b): pinned section
// first, then every other note by last updated; deleted notes skipped; a
// section is omitted when it would be empty; nothing is truncated.
import assert from 'node:assert/strict'
import { buildHomeList } from '../src/homeList.ts'
import { resolveCurrentSpace } from '../src/currentSpace.ts'
import { component, compile, find, flush, read } from './component-harness.mjs'

const note = (noteId, pinned, updatedAt, deleted = false) => ({
  noteId,
  pinned,
  updatedAt,
  deleted,
  name: noteId,
  folderId: 'f1'
})

const labels = (items) => items.map((i) => (i.kind === 'section' ? i.title : i.note.noteId))

// Empty space → no items at all (Home shows its empty state).
assert.deepEqual(buildHomeList([]), [])

// Pinned notes come first (newest first), then the recent notes (newest
// first); pinned notes do not repeat under Recent.
assert.deepEqual(
  labels(buildHomeList([note('a', false, 100), note('b', true, 300), note('c', true, 200), note('d', false, 400)])),
  ['Pinned', 'b', 'c', 'Recent', 'd', 'a']
)

// Only pinned → no Recent header; only unpinned → no Pinned header.
assert.deepEqual(labels(buildHomeList([note('a', true, 1)])), ['Pinned', 'a'])
assert.deepEqual(labels(buildHomeList([note('a', false, 1)])), ['Recent', 'a'])

// Deleted notes never appear, even when pinned.
assert.deepEqual(buildHomeList([note('a', true, 5, true), note('b', false, 3, true)]), [])

// Recent lists every note of the space (no limit).
{
  const items = buildHomeList(Array.from({ length: 30 }, (_, i) => note(`n${i}`, false, i)))
  assert.equal(items.length, 31) // Recent header + 30 notes
}

// Keys are unique and note keys are the note ids (FlatList keyExtractor).
{
  const items = buildHomeList([note('a', false, 1), note('b', true, 2)])
  assert.equal(new Set(items.map((i) => i.key)).size, items.length)
  for (const item of items) {
    if (item.kind === 'note') assert.equal(item.key, item.note.noteId)
  }
}

// Sorting is newest first within each section.
assert.deepEqual(labels(buildHomeList([note('old', true, 1), note('new', true, 2)])), ['Pinned', 'new', 'old'])
assert.deepEqual(labels(buildHomeList([note('old', false, 1), note('new', false, 2)])), ['Recent', 'new', 'old'])

// Drive Home with the real live-refresh hook and deterministic RPCs and timers.
{
  const calls = []
  const personal = { spaceId: 'personal', kind: 'personal', name: 'Personal', writable: true }
  const team = { spaceId: 'team', kind: 'shared', name: 'Team', writable: true }
  let spaces = [team, personal]
  let selected = 'missing'
  let collectionRefresh
  let liveRefresh
  let onEvent
  let timer
  let pendingNotes
  let finishNotes
  const summaries = Array.from({ length: 100 }, (_, i) => ({
    ...note(`n${i}`, false, i),
    excerpt: i < 2 ? '' : `Excerpt ${i}`
  }))
  const call = async (method, params) => {
    calls.push([method, params.spaceId])
    if (method === 'spaces.list') return spaces
    if (method === 'notes.list') {
      if (pendingNotes) return pendingNotes
      return params.spaceId === 'personal'
        ? [...summaries, note('deleted', false, 100, true)]
        : [{ ...note('team-note', false, 1), excerpt: 'Team excerpt' }]
    }
    if (method === 'folders.list') return []
    if (method === 'members.list') return { devices: [] }
    if (method === 'notes.get') return { body: 'Full note body' }
    assert.fail(`Unexpected RPC ${method}`)
  }
  const native = {
    FlatList: 'FlatList',
    StyleSheet: { create: (s) => s, hairlineWidth: 1 },
    Text: 'Text',
    TouchableOpacity: 'TouchableOpacity',
    View: 'View',
    Animated: { Value: class {}, View: 'Animated.View' },
    PanResponder: { create: () => ({ panHandlers: {} }) }
  }
  const theme = { colors: { devices: {}, textMuted: 'muted' }, sync: {}, elevation: { raised: {} } }
  const common = {
    'react-native': native,
    'lucide-react-native': {},
    '../theme': { useTheme: () => theme },
    '../api': { call }
  }
  const row = component(
    '../src/components/NoteRow.tsx',
    {
      ...common,
      '../format': { formatRelativeTime: () => '', stripMarkdown: (body) => body }
    },
    'NoteRow'
  )
  const screen = component('../src/screens/Home.tsx', {
    ...common,
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    '../account': { useAccountStatus: () => ({ status: null }) },
    '../account/Reminder': {},
    '../confirm': {},
    '../updates/UpdateCard': {},
    '../updates/UpdateRequired': {},
    '../updates/useSpaceUpdateRequired': { useSpaceUpdateRequired: () => false },
    './FabMenu': {},
    '../labels': {},
    '../nav': { useNav: () => ({ current: { name: 'home' } }), useBackHandler() {} },
    '../spaceActions': {},
    '../components/Drawer': { Drawer: 'Drawer' },
    '../components/NoteRow': { NoteRow: 'NoteRow' },
    '../homeList': { buildHomeList },
    '../currentSpace': { resolveCurrentSpace },
    '../selectedSpace': {
      getSelectedSpace: () => selected,
      isSelectedSpaceLoaded: () => true,
      setSelectedSpace: (id) => {
        selected = id
      }
    },
    '../hooks/useBackendEvent': {
      useBackendEvent: (name, refresh) => {
        assert.equal(name, 'spaces.changed')
        collectionRefresh = refresh
      }
    },
    '../hooks/useLiveRefresh': {
      useLiveRefresh: (refresh, opts) => {
        liveRefresh = [refresh, opts]
      }
    }
  })
  const live = {}
  const react = { useRef: (current) => ({ current }), useEffect: (effect) => effect() }
  const api = {
    onEvent: (listener) => {
      onEvent = listener
      return () => {
        onEvent = undefined
      }
    }
  }
  new Function('require', 'exports', 'setTimeout', 'clearTimeout', compile(read('../src/hooks/useLiveRefresh.ts')))(
    (id) => (id === 'react' ? react : api),
    live,
    (callback) => {
      timer = callback
      return 1
    },
    () => {
      timer = undefined
    }
  )
  const emit = async (name, data) => {
    if (name === 'spaces.changed') void collectionRefresh()
    onEvent?.(name, data)
    const callback = timer
    timer = undefined
    callback?.()
    await flush()
  }
  const renderList = () => find(screen.render(), (n) => n.type === 'FlatList').props
  renderList()
  const mountCleanup = screen.effects()
  await flush()
  renderList()
  screen.effects()
  await flush()
  let list = renderList()
  screen.effects()
  assert.equal(selected, 'personal')
  assert.deepEqual(calls, [
    ['spaces.list', undefined],
    ['notes.list', 'personal'],
    ['folders.list', 'personal'],
    ['members.list', 'personal']
  ])
  assert.deepEqual(labels(list.data), ['Recent', ...[...summaries].reverse().map((n) => n.noteId)])
  for (const item of list.data.slice(1)) {
    const props = list.renderItem({ item }).props
    const excerpt = find(row.render(props), (n) => n.type === 'Text' && n.props.style?.[1]?.color === 'muted')
    assert.equal(excerpt.props.children[0], item.note.excerpt || ' ')
    row.effects()
  }
  assert.equal(calls.filter(([method]) => method === 'notes.get').length, 0)

  live.useLiveRefresh(...liveRefresh)
  calls.length = 0
  await emit('space.changed', { spaceId: 'team' })
  assert.deepEqual(calls, [])
  await emit('space.changed', { spaceId: 'personal' })
  assert.deepEqual(calls.splice(0), [
    ['notes.list', 'personal'],
    ['folders.list', 'personal'],
    ['spaces.list', undefined]
  ])
  await emit('spaces.changed')
  assert.deepEqual(calls.splice(0), [['spaces.list', undefined]])

  // A late response from the removed space cannot fill the fallback list.
  pendingNotes = new Promise((resolve) => {
    finishNotes = resolve
  })
  await emit('space.changed', { spaceId: 'personal' })
  pendingNotes = undefined
  spaces = [team]
  await emit('spaces.changed')
  assert.deepEqual(renderList().data, [])
  const fallbackCleanup = screen.effects()
  await flush()
  finishNotes([note('stale', false, 999)])
  await flush()
  list = renderList()
  assert.deepEqual(labels(list.data), ['Recent', 'team-note'])
  assert.equal(selected, 'team')

  // A response after unmount cannot update a Home list or its selection.
  pendingNotes = new Promise((resolve) => {
    finishNotes = resolve
  })
  live.useLiveRefresh(...liveRefresh)
  await emit('space.changed', { spaceId: 'team' })
  for (const cleanup of [...mountCleanup, ...fallbackCleanup]) cleanup()
  finishNotes([note('after-unmount', false, 1)])
  await flush()
  assert.deepEqual(labels(renderList().data), ['Recent', 'team-note'])
}

console.log('home-list.test: ok')
