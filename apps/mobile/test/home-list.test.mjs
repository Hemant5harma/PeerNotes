// Pure-logic tests for the Home list builder (redesign 8b): pinned section
// first, then every other note by last updated; deleted notes skipped; a
// section is omitted when it would be empty; nothing is truncated.
import assert from 'node:assert/strict'
import { deviceColorIds } from '../../../packages/shared/src/palette.ts'
import { buildFolderPaths, buildHomeList } from '../src/homeList.ts'
import { resolveCurrentSpace } from '../src/currentSpace.ts'
import { component, compile, find, flush, nodes, read, text } from './component-harness.mjs'

const note = (noteId, pinned, updatedAt, deleted = false) => ({
  noteId,
  pinned,
  updatedAt,
  deleted,
  name: noteId,
  folderId: 'f1'
})

const labels = (items) => items.map((i) => (i.kind === 'section' ? i.title : i.note.noteId))
const control = (tree, label) => find(tree, (node) => node.props.accessibilityLabel === label)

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
  assert.equal(items[0].count, 30)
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
assert.deepEqual(
  buildHomeList([note('a', true, 1), note('b', false, 2), note('c', false, 3, true)])
    .filter((item) => item.kind === 'section')
    .map((section) => section.count),
  [1, 1]
)
assert.deepEqual(
  [
    ...buildFolderPaths([
      { folderId: 'f1', parentId: 'root', name: 'Portugal' },
      { folderId: 'root', parentId: null, name: 'Travel' },
      { folderId: 'gone', parentId: null, name: 'Deleted', deleted: true },
      { folderId: 'orphan', parentId: 'gone', name: 'Orphan' }
    ])
  ],
  [
    ['f1', 'Travel › Portugal'],
    ['root', 'Travel'],
    ['orphan', 'Orphan']
  ]
)

// Drive Home with the real live-refresh hook and deterministic RPCs and timers.
{
  const calls = []
  const personal = { spaceId: 'personal', kind: 'personal', name: 'Personal', writable: true }
  const team = { spaceId: 'team', kind: 'shared', name: 'Team', writable: true, person: 'owner' }
  let spaces = [team, personal]
  let teamNotes = [{ ...note('team-note', false, 1), excerpt: 'Team excerpt' }]
  let syncStates = [{ spaceId: 'personal', state: 'up-to-date' }]
  let syncPoll
  let account = null
  let selected = 'missing'
  let drawerOpen = false
  let reportedSpace
  let back
  const alerts = []
  const routes = []
  let collectionRefresh
  let liveRefresh
  let onEvent
  let timer
  let pendingNotes
  let finishNotes
  const summaries = Array.from({ length: 100 }, (_, i) => ({
    ...note(`n${i}`, false, i),
    excerpt: i < 2 ? '' : `Excerpt ${i}`,
    updatedBy: i === 99 ? 'this-device' : i === 98 ? 'other-device' : ''
  }))
  const call = async (method, params) => {
    calls.push([method, params.spaceId])
    if (method === 'spaces.list') return spaces
    if (method === 'sync.status') return syncStates
    if (method === 'notes.list') {
      if (pendingNotes) return pendingNotes
      return params.spaceId === 'personal' ? [...summaries, note('deleted', false, 100, true)] : teamNotes
    }
    if (method === 'folders.list') {
      return [
        { folderId: 'f1', parentId: 'root', name: 'Portugal' },
        { folderId: 'root', parentId: null, name: 'Travel' }
      ]
    }
    if (method === 'members.list')
      return {
        persons: [{ personId: 'mira', displayName: 'Mira' }],
        devices: [
          { writer: 'this-device', thisDevice: true },
          { writer: 'other-device', person: 'mira', label: 'Phone' }
        ]
      }
    if (method === 'notes.get') return { body: 'Full note body' }
    assert.fail(`Unexpected RPC ${method}`)
  }
  const native = {
    Alert: { alert: (...args) => alerts.push(args) },
    AppState: { currentState: 'active' },
    FlatList: 'FlatList',
    Modal: 'Modal',
    StyleSheet: { create: (s) => s, hairlineWidth: 1 },
    Text: 'Text',
    TouchableOpacity: 'TouchableOpacity',
    View: 'View',
    Animated: {
      Value: class {
        setValue() {}
      },
      View: 'Animated.View',
      spring: () => ({ start() {} })
    },
    PanResponder: { create: (panHandlers) => ({ panHandlers }) }
  }
  const theme = {
    colors: { devices: Object.fromEntries(deviceColorIds.map((id) => [id, id])), textMuted: 'muted' },
    sync: {},
    elevation: { raised: {} }
  }
  const common = {
    'react-native': native,
    'lucide-react-native': { CheckCheck: 'CheckCheck', CircleAlert: 'CircleAlert' },
    '../theme': { useTheme: () => theme },
    '../api': { call, onEvent: () => () => {} }
  }
  const row = component(
    '../src/components/NoteRow.tsx',
    {
      ...common,
      '@peernotes/shared/palette': { deviceColorIds },
      '../format': { formatRelativeTime: () => '', stripMarkdown: (body) => body }
    },
    'NoteRow'
  )
  const nav = { current: { name: 'home' }, push: (...params) => routes.push(params) }
  const props = {
    onDrawerOpenChange: (open) => {
      drawerOpen = open
    },
    onCurrentSpaceChange: (space) => {
      reportedSpace = space
    }
  }
  const homeMocks = {
    ...common,
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    '../account': { useAccountStatus: () => ({ status: account }) },
    '../account/Reminder': {},
    '../confirm': {},
    '../updates/UpdateCard': {},
    '../updates/UpdateRequired': { default: 'UpdateRequired', __esModule: true },
    '../labels': {
      syncLabels: {
        'up-to-date': { short: 'Up to date', color: 'green' },
        'update-required': { short: 'Update required', color: 'red' }
      }
    },
    '../nav': {
      useNav: () => nav,
      useBackHandler: (handler) => {
        back = handler
      }
    },
    '../spaceActions': {},
    '../components/Drawer': { Drawer: 'Drawer' },
    '../components/DeleteSpaceModal': { DeleteSpaceModal: 'DeleteSpaceModal' },
    '../components/NoteRow': { NoteRow: 'NoteRow' },
    '../homeList': { buildFolderPaths, buildHomeList },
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
    },
    setInterval: (callback) => {
      syncPoll = callback
    }
  }
  const screen = component('../src/screens/Home.tsx', homeMocks)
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
  const renderHome = () => screen.render({ ...props, drawerOpen })
  const renderList = () => find(renderHome(), (n) => n.type === 'FlatList').props
  renderList()
  const mountCleanup = screen.effects()
  await flush()
  renderList()
  screen.effects()
  await flush()
  let list = renderList()
  screen.effects()
  assert.equal(selected, 'personal')
  assert.equal(reportedSpace, personal)
  assert.deepEqual(calls, [
    ['spaces.list', undefined],
    ['sync.status', undefined],
    ['notes.list', 'personal'],
    ['folders.list', 'personal'],
    ['members.list', 'personal']
  ])
  const home = renderHome()
  assert.match(text(home), /Synced/)
  assert.equal(
    nodes(home).some((n) => n.props.accessibilityLabel === 'Space options'),
    false
  )
  control(home, 'Open Library, Personal').props.onPress()
  assert.equal(find(renderHome(), (n) => n.type === 'Drawer').props.open, true)
  assert.equal(back(), true)
  assert.equal(drawerOpen, false)
  const libraryRoute = { name: 'home', params: { openLibrary: true } }
  const drawer = () => find(renderHome(), (n) => n.type === 'Drawer').props
  const navigate = (route) => {
    nav.current = route
    renderHome()
    screen.effects()
  }
  navigate(libraryRoute)
  assert.equal(drawer().open, true)
  drawer().onClose()
  navigate(libraryRoute)
  assert.equal(drawer().open, false)
  navigate({ ...libraryRoute })
  assert.equal(drawer().open, true)
  drawer().onClose()
  navigate(libraryRoute)
  assert.equal(drawer().open, false)
  control(list.ListHeaderComponent, 'Browse folders').props.onPress()
  assert.equal(drawerOpen, true)
  renderHome()
  back()
  control(list.renderItem({ item: list.data[0] }), 'Recent, 100 notes')
  assert.deepEqual(labels(list.data), ['Recent', ...[...summaries].reverse().map((n) => n.noteId)])
  for (const item of list.data.slice(1)) {
    const props = list.renderItem({ item }).props
    const excerpt = find(row.render(props), (n) => n.type === 'Text' && n.props.style?.[1]?.color === 'muted')
    assert.equal(excerpt.props.children[0], item.note.excerpt || ' ')
    row.effects()
  }
  const rowProps = list.renderItem({ item: list.data[1] }).props
  assert.equal(rowProps.folderName, 'Travel › Portugal')
  assert.equal(rowProps.writerName, 'You')
  assert.equal(list.renderItem({ item: list.data[2] }).props.writerName, 'Mira')
  const rowTree = row.render(rowProps)
  assert.match(text(rowTree), /Travel › PortugalYou/)
  assert.ok(nodes(rowTree).some((n) => n.props.style?.[0]?.width === 8))
  const compact = row.render({ ...rowProps, compact: true, interactive: false })
  assert.doesNotMatch(text(compact), /Excerpt/)
  assert.match(text(compact), /Travel › PortugalYou/)
  const openCompact = find(compact, (n) => n.props.accessibilityRole === 'button')
  assert.equal(openCompact.props.style[1].minHeight, 56)
  assert.equal(openCompact.props.onLongPress, undefined)
  openCompact.props.onPress()
  assert.deepEqual(routes.pop(), ['editor', { spaceId: 'personal', noteId: 'n99' }])
  const gesture = find(
    row.render({
      ...rowProps,
      onTogglePin: (note) => routes.push(['pin', note.noteId]),
      onDelete: (note) => routes.push(['delete', note.noteId])
    }),
    (n) => n.type === 'Animated.View'
  ).props
  assert.equal(gesture.onMoveShouldSetPanResponder(null, { dx: 80, dy: 0 }), true)
  gesture.onPanResponderMove(null, { dx: 72 })
  gesture.onPanResponderRelease()
  assert.deepEqual(routes, [])
  for (const [dx, action] of [
    [80, 'pin'],
    [-80, 'delete']
  ]) {
    gesture.onPanResponderMove(null, { dx })
    gesture.onPanResponderRelease()
    assert.deepEqual(routes.pop(), [action, 'n99'])
  }
  rowProps.onLongPress(rowProps.note)
  assert.equal(find(renderHome(), (n) => n.props.note?.noteId === 'n99').props.note, rowProps.note)
  find(renderHome(), (n) => n.props.onClose && n.props.note?.noteId === 'n99').props.onClose()
  const actionScreen = component('../src/screens/Home.tsx', homeMocks, 'NoteActions', true)
  const actionCalls = []
  const sheet = actionScreen.render({
    note: rowProps.note,
    onClose: () => actionCalls.push('close'),
    onMove: () => actionCalls.push('move'),
    onPin: () => actionCalls.push('pin'),
    onDelete: () => actionCalls.push('delete')
  })
  for (const label of ['Move', 'Pin', 'Delete']) control(sheet, label).props.onPress()
  sheet.props.onRequestClose()
  assert.deepEqual(actionCalls, ['close', 'move', 'close', 'pin', 'close', 'delete', 'close'])
  assert.equal(calls.filter(([method]) => method === 'notes.get').length, 0)

  syncStates = [{ spaceId: 'personal', state: 'update-required' }]
  syncPoll()
  await flush()
  assert.match(text(renderHome()), /Update required/)
  find(renderList().ListHeaderComponent, (n) => n.type === 'UpdateRequired')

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
  assert.doesNotMatch(text(renderHome()), /Update required/)
  control(renderHome(), 'Space options').props.onPress()
  assert.deepEqual(
    alerts.at(-1)[2].map(({ text }) => text),
    ['Cancel', 'Share & members']
  )
  alerts.at(-1)[2][1].onPress()
  assert.deepEqual(routes.pop(), ['members', { spaceId: 'team', spaceName: 'Team' }])
  account = { personId: 'another-person' }
  control(renderHome(), 'Space options').props.onPress()
  assert.equal(alerts.at(-1)[2][2].text, 'Leave space')
  account = { personId: 'owner' }
  control(renderHome(), 'Space options').props.onPress()
  assert.equal(alerts.at(-1)[2][2].text, 'Delete space')
  alerts.at(-1)[2][2].onPress()
  find(renderHome(), (n) => n.type === 'DeleteSpaceModal')

  const previousTeamNotes = teamNotes
  teamNotes = []
  list.onRefresh()
  await flush()
  assert.match(text(renderList().ListEmptyComponent), /No notes yet\. Tap New note to write one\./)
  teamNotes = previousTeamNotes
  renderList().onRefresh()
  await flush()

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

{
  const personal = { spaceId: 'personal', kind: 'personal', name: 'Personal', writable: true }
  const remembered = { spaceId: 'remembered', kind: 'shared', name: 'Team', writable: true }
  const folderSpace = { spaceId: 'folder-space', kind: 'shared', name: 'Family', writable: true }
  const spaces = [personal, remembered, folderSpace]
  const calls = []
  let pendingCreate
  let failCreate = false
  const call = async (method, params) => {
    calls.push([method, params])
    if (method === 'spaces.list') return spaces
    if (method === 'folders.list') {
      return params.spaceId === remembered.spaceId
        ? [
            { folderId: 'old', deleted: true },
            { folderId: 'live', deleted: false }
          ]
        : []
    }
    if (method === 'folders.create') return { folderId: 'created-folder' }
    if (method === 'notes.createText') {
      if (failCreate) throw new Error('Disk full')
      if (pendingCreate) return pendingCreate
      return { noteId: 'new' }
    }
    assert.fail(`Unexpected RPC ${method}`)
  }
  const noteHelpers = {}
  new Function('require', 'exports', compile(read('../src/newNote.ts')))((id) => {
    assert.equal(id, './api')
    return { call }
  }, noteHelpers)
  const { createNewNote } = noteHelpers

  const nav = { current: { name: 'home' } }
  const routes = []
  const alerts = []
  const library = []
  nav.push = async (...args) => routes.push(args)
  nav.reset = async (...args) => routes.push(args)
  let spaceEvents
  const native = {
    Alert: { alert: (...args) => alerts.push(args) },
    Modal: 'Modal',
    StyleSheet: { create: (styles) => styles, hairlineWidth: 1 },
    Text: 'Text',
    TouchableOpacity: 'TouchableOpacity',
    View: 'View'
  }
  const theme = { colors: { selected: 'selected' }, elevation: {} }
  const imports = {
    ...Object.fromEntries(
      [
        'react-native-safe-area-context',
        'expo-status-bar',
        '@react-native-community/netinfo',
        './src/lifecycle',
        './src/foreground',
        './src/deeplinks',
        './src/settings',
        ...[
          'Starting',
          'Home',
          'Spaces',
          'CreateSpace',
          'Folders',
          'CreateFolder',
          'FolderNotes',
          'Editor',
          'Search',
          'Today',
          'Settings',
          'Onboarding',
          'RecoveryPhrase',
          'Devices',
          'Logout',
          'LinkDevice',
          'Profile',
          'Join',
          'JoinSpace',
          'ScanQr',
          'History',
          'Revision',
          'ImageViewer',
          'Members',
          'NoteInfo',
          'Invite',
          'LinkApprovalPrompt'
        ].map((screen) => './src/screens/' + screen)
      ].map((id) => [id, {}])
    ),
    'react-native': native,
    'lucide-react-native': {},
    './src/api': {
      call,
      onEvent: (listener) => {
        spaceEvents = listener
        return () => {
          spaceEvents = undefined
        }
      }
    },
    './src/nav': { useNav: () => nav },
    './src/theme': { useTheme: () => theme },
    './src/screens/FabMenu': { default: 'FabMenu', __esModule: true },
    './src/currentSpace': { resolveCurrentSpace },
    './src/labels': { userMessage: (error) => error.message },
    './src/newNote': { createNewNote },
    './src/selectedSpace': { loadSelectedSpace: async () => remembered.spaceId }
  }
  const bar = component('../App.tsx', imports, 'TabBar', true)
  const visibility = component('../App.tsx', imports, 'showsTabBar', true)
  for (const route of ['home', 'search', 'today', 'folderNotes']) assert.equal(visibility.render(route), true)
  for (const route of ['editor', 'settings', 'folders']) assert.equal(visibility.render(route), false)
  let homeSpace = personal
  const render = () => bar.render({ homeSpace, onLibraryChange: (open) => library.push(open), bottomInset: 24 })
  const newButton = () => control(render(), 'New note').props
  assert.equal(render().props.style[1].minHeight, 88)
  assert.equal(control(render(), 'Spaces').props.accessibilityState.selected, true)
  assert.ok(nodes(control(render(), 'Spaces')).some((n) => n.props.style?.[1]?.backgroundColor === 'selected'))
  control(render(), 'Spaces').props.onPress()
  assert.deepEqual(library.splice(0), [true])
  assert.deepEqual(routes, [])
  control(render(), 'Spaces').props.onLongPress()
  assert.deepEqual(routes.pop(), ['home'])
  assert.deepEqual(library.splice(0), [false])
  control(render(), 'Today').props.onPress()
  assert.deepEqual(routes.pop(), ['today'])

  homeSpace = { ...personal, writable: false }
  assert.equal(newButton().accessibilityState.disabled, true)
  newButton().onPress()
  await flush()
  assert.deepEqual(calls, [])

  const switchRoute = async (name, params) => {
    nav.current = { name, params }
    assert.equal(newButton().disabled, true)
    bar.effects()
    await flush()
    calls.splice(0)
  }
  await switchRoute('folderNotes', { spaceId: folderSpace.spaceId, folderId: 'portugal' })
  assert.equal(newButton().disabled, false)
  assert.equal(control(render(), 'Spaces').props.accessibilityState.selected, true)
  control(render(), 'Spaces').props.onPress()
  await flush()
  assert.deepEqual(routes.pop(), ['home'])
  assert.equal(library.at(-1), true)
  let finishCreate
  pendingCreate = new Promise((resolve) => {
    finishCreate = resolve
  })
  const tap = newButton().onPress
  tap()
  tap()
  assert.equal(newButton().accessibilityState.busy, true)
  assert.deepEqual(calls.splice(0), [
    ['notes.createText', { spaceId: folderSpace.spaceId, folderId: 'portugal', name: 'Untitled', text: '' }]
  ])
  finishCreate({ noteId: 'folder-note' })
  await flush()
  pendingCreate = undefined
  assert.deepEqual(routes.pop(), ['editor', { spaceId: folderSpace.spaceId, noteId: 'folder-note', focus: 'body' }])

  folderSpace.writable = false
  spaceEvents('space.changed')
  await flush()
  assert.equal(newButton().disabled, true)

  await switchRoute('search')
  assert.equal(control(render(), 'Search').props.accessibilityState.selected, true)
  newButton().onLongPress()
  const menu = () => find(render(), (n) => n.type === 'FabMenu').props
  assert.equal(menu().visible, true)
  menu().onClose()
  assert.equal(menu().visible, false)
  newButton().onLongPress()
  menu().onPick('checklist')
  await flush()
  assert.deepEqual(calls.splice(0), [
    ['folders.list', { spaceId: remembered.spaceId }],
    ['notes.createText', { spaceId: remembered.spaceId, folderId: 'live', name: 'Checklist', text: '- [ ] ' }]
  ])
  assert.deepEqual(routes.pop(), ['editor', { spaceId: remembered.spaceId, noteId: 'new' }])
  assert.equal(menu().visible, false)

  await switchRoute('today')
  failCreate = true
  newButton().onPress()
  await flush()
  assert.deepEqual(alerts.pop(), ['Couldn’t create note', 'Disk full'])
  assert.equal(newButton().disabled, false)
  failCreate = false
  newButton().onPress()
  await flush()
  assert.deepEqual(routes.pop(), ['editor', { spaceId: remembered.spaceId, noteId: 'new', focus: 'body' }])
  calls.splice(0)

  await createNewNote(personal.spaceId, null, 'note')
  assert.deepEqual(calls, [
    ['folders.list', { spaceId: personal.spaceId }],
    ['folders.create', { spaceId: personal.spaceId, name: 'Notes' }],
    ['notes.createText', { spaceId: personal.spaceId, folderId: 'created-folder', name: 'Untitled', text: '' }]
  ])

  const menuScreen = component('../src/screens/FabMenu.tsx', {
    'react-native': native,
    'lucide-react-native': {},
    '../theme': { useTheme: () => theme }
  })
  const menuActions = []
  const onClose = () => menuActions.push('closed')
  const menuTree = menuScreen.render({ visible: true, onPick: (action) => menuActions.push(action), onClose })
  control(menuTree, 'New note').props.onPress()
  control(menuTree, 'Quick checklist').props.onPress()
  control(menuTree, 'Close new note menu').props.onPress()
  menuTree.props.onRequestClose()
  assert.deepEqual(menuActions, ['note', 'checklist', 'closed', 'closed'])
}

console.log('home-list.test: ok')
