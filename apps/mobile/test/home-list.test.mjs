// Pure-logic tests for the Home list builder (redesign 8b): pinned section
// first, then every other note by last updated; deleted notes skipped; a
// section is omitted when it would be empty; nothing is truncated.
import assert from 'node:assert/strict'
import { deviceColorIds } from '../../../packages/shared/src/palette.ts'
import { buildFolderPaths, buildHomeList } from '../src/homeList.ts'
import { canWrite } from '../src/canWrite.ts'
import { resolveCurrentSpace } from '../src/currentSpace.ts'
import { folderTrail, indexFolderTree } from '../src/folderTree.ts'
import * as screenMemory from '../src/screenMemory.ts'
import * as styleTokens from '../src/theme/tokens.ts'
import { component, compile, find, flush, nodes, read, text } from './component-harness.mjs'

const scroll = {}
new Function('require', 'exports', compile(read('../src/listScroll.ts')))(() => screenMemory, scroll)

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
  const team = { spaceId: 'team', kind: 'shared', name: 'Team', writable: true, role: 'editor', person: 'owner' }
  let spaces = [team, personal]
  let teamNotes = [{ ...note('team-note', false, 1), excerpt: 'Team excerpt' }]
  let syncStates = [{ spaceId: 'personal', state: 'up-to-date' }]
  let syncPoll
  let account = null
  let selected = 'missing'
  let scrollRequest = 0
  const scrolls = []
  let reportedSpace
  let back
  const alerts = []
  const leaveConfirmations = []
  const routes = []
  let collectionRefresh
  let liveRefresh
  let onEvent
  let timer
  let pendingNotes
  let finishNotes
  const noteWrites = []
  let expireUndo
  let undoDelay
  let undoEntry
  let listFailure = false
  let catalogueFailure = false
  let keptPlace = null
  let keptListener
  let keptEvent
  let keptLoadCount = 0
  let failResumeLookup = false
  let hideResumeFolder = false
  const setKeptPlace = (place) => {
    keptPlace = place
    keptListener?.(place)
  }
  const summaries = Array.from({ length: 100 }, (_, i) => ({
    ...note(`n${i}`, false, i),
    excerpt: i < 2 ? '' : `Excerpt ${i}`,
    updatedBy: i === 99 ? 'this-device' : i === 98 ? 'other-device' : ''
  }))
  const call = async (method, params) => {
    calls.push([method, params.spaceId])
    if (method === 'spaces.list') {
      if (catalogueFailure) throw new Error('Could not load spaces')
      return spaces
    }
    if (method === 'sync.status') return syncStates
    if (method === 'notes.list') {
      if (pendingNotes) return pendingNotes
      if (listFailure) throw new Error('Could not load notes')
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
    if (method === 'notes.get') {
      const notes = params.spaceId === 'personal' ? summaries : teamNotes
      const found = notes.find(({ noteId }) => noteId === params.noteId)
      if (!found) throw new Error('Missing note')
      return found
    }
    if (['notes.move', 'notes.pin', 'notes.delete', 'notes.restore'].includes(method)) {
      assert.equal(noteActionsProps().note, undefined, 'The sheet closes before writing')
      noteWrites.push([method, params])
      const index = summaries.findIndex(({ noteId }) => noteId === params.noteId)
      assert.notEqual(index, -1)
      const changes =
        method === 'notes.move'
          ? { folderId: params.folderId }
          : method === 'notes.pin'
            ? { pinned: params.pinned }
            : { deleted: method === 'notes.delete' }
      summaries[index] = { ...summaries[index], ...changes }
      return
    }
    assert.fail(`Unexpected RPC ${method}`)
  }
  const native = {
    Alert: { alert: (...args) => alerts.push(args) },
    AppState: { currentState: 'active' },
    FlatList: 'FlatList',
    Modal: 'Modal',
    Pressable: 'Pressable',
    ScrollView: 'ScrollView',
    StyleSheet: { create: (s) => s, hairlineWidth: 1, absoluteFill: {} },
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
    'lucide-react-native': new Proxy({}, { get: (_, name) => name }),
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
  const nav = {
    current: { name: 'home' },
    push: (...params) => routes.push(params),
    pop: () => routes.push(['pop'])
  }
  const props = {
    onCurrentSpaceChange: (space) => {
      reportedSpace = space
    },
    bottomBar: { type: 'BrowsingBar', props: {} }
  }
  const confirm = {}
  const confirmMocks = {
    'react-native': native,
    './api': { call },
    './deeplinkParse': {},
    './keptPlace': {
      loadKeptPlace: () => kept.loadKeptPlace(),
      clearKeptPlace: (spaceId, noteId) => kept.clearKeptPlace(spaceId, noteId)
    },
    './labels': { userMessage: String },
    './settings': { getSetting: () => true }
  }
  new Function('require', 'exports', 'setTimeout', 'clearTimeout', compile(read('../src/confirm.ts')))(
    (id) => {
      assert.ok(id in confirmMocks, 'Missing mock for ' + id)
      return confirmMocks[id]
    },
    confirm,
    (callback, delay) => {
      expireUndo = callback
      undoDelay = delay
      return 1
    },
    () => {}
  )
  confirm.subscribeNoteUndo((entry) => {
    undoEntry = entry
    if (entry) screenMemory.forgetDeletedNotes(entry.spaceId, new Set(entry.notes.map((note) => note.noteId)))
  })
  const kept = {
    loadKeptPlace: async () => {
      keptLoadCount++
      return keptPlace
    },
    getKeptPlace: () => keptPlace,
    subscribeKeptPlace: (listener) => {
      keptListener = listener
      return () => {
        keptListener = undefined
      }
    },
    clearKeptPlace: (spaceId, noteId) => {
      if (keptPlace?.spaceId === spaceId && keptPlace?.noteId === noteId) setKeptPlace(null)
    }
  }
  const resumeFile = '../src/components/ResumeCard.tsx'
  const resumeMocks = {
    ...common,
    'react-native': native,
    '../keptPlace': kept,
    '../api': {
      call: async (method, params) => {
        assert.equal(method, 'notes.list', 'Resume looks up live metadata without reading note bodies')
        if (failResumeLookup) throw new Error('Backend timed out')
        if (hideResumeFolder) return []
        return call(method, params)
      },
      onEvent: (listener) => {
        keptEvent = listener
        return () => {
          keptEvent = undefined
        }
      }
    }
  }
  const resume = component(resumeFile, resumeMocks, 'useResumePlace')
  const card = component(resumeFile, resumeMocks, 'ResumeCard')
  const selectionFile = '../src/components/SelectionBar.tsx'
  const selectionMocks = {
    ...common,
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    '../confirm': confirm,
    '../labels': { userMessage: String },
    '../settings': { getSetting: () => true },
    '../keptPlace': kept
  }
  const selection = component(selectionFile, selectionMocks, 'useNoteSelection')
  const header = component(selectionFile, selectionMocks, 'SelectionHeader')
  const drawerExports = {}
  const drawerImports = {
    ...common,
    react: {},
    'react-native-safe-area-context': {},
    '../confirm': { confirmLeaveSpace: (name, accept) => leaveConfirmations.push({ name, accept }) },
    '../folderTree': {},
    '../nav': {},
    '../theme/tokens': styleTokens,
    './DeleteSpaceModal': {}
  }
  new Function('require', 'exports', compile(read('../src/components/Drawer.tsx')))((id) => {
    assert.ok(id in drawerImports, `Missing Drawer mock for ${id}`)
    return drawerImports[id]
  }, drawerExports)
  const homeMocks = {
    '../canWrite': { canWrite },
    ...common,
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    '../account': { useAccountStatus: () => ({ status: account }) },
    '../account/Reminder': { PhraseReminder: 'PhraseReminder' },
    '../screenMemory': screenMemory,
    '../listScroll': scroll,
    '../components/ListLoadError': { ListLoadError: 'ListLoadError' },
    '../confirm': confirm,
    '../updates/UpdateCard': {},
    '../updates/UpdateRequired': { default: 'UpdateRequired', __esModule: true },
    '../labels': {
      syncText: () => 'Up to date with connected devices.',
      syncLabel: (state, kind) =>
        ({
          'up-to-date': { short: 'Up to date', color: 'green' },
          'update-required': { short: 'Update required', color: 'red' },
          'no-peers': {
            short: kind === 'personal' ? 'Waiting for your other devices' : 'Waiting for other devices',
            color: 'amber'
          }
        })[state]
    },
    '../nav': {
      useNav: () => nav,
      useBackHandler: (handler) => {
        back = handler
      }
    },
    '../spaceActions': {},
    '../components/Drawer': { ...drawerExports, Drawer: 'Drawer' },
    '../components/DeleteSpaceModal': { DeleteSpaceModal: 'DeleteSpaceModal' },
    '../components/NoteActionsSheet': { NoteActionsSheet: 'NoteActionsSheet' },
    '../components/NoteRow': { NoteRow: 'NoteRow' },
    '../components/ResumeCard': { ResumeCard: 'ResumeCard', useResumePlace: resume.render },
    '../components/SelectionBar': {
      SelectionBar: 'SelectionBar',
      SelectionHeader: 'SelectionHeader',
      useNoteSelection: selection.render,
      applyToNotes: (notes, update) => Promise.all(notes.map(update))
    },
    '../components/SpaceSwitcher': { SpaceSwitcher: 'SpaceSwitcher' },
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
  let sheetBack
  const sheetMocks = {
    ...common,
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 24 }) },
    '../confirm': confirm,
    '../folderTree': { folderTrail, indexFolderTree },
    '../labels': { userMessage: String },
    '../nav': {
      useNav: () => nav,
      useBackHandler: (handler) => {
        sheetBack = handler
      }
    },
    '../noteActions': {
      setNotePinned: (spaceId, note) => call('notes.pin', { spaceId, noteId: note.noteId, pinned: !note.pinned })
    },
    './NoteSheet': { NoteSheet: 'NoteSheet' }
  }
  const noteActionsFile = '../src/components/NoteActionsSheet.tsx'
  const noteActions = component(noteActionsFile, sheetMocks, 'NoteActionsSheet')
  const actionPanel = component(noteActionsFile, sheetMocks, 'ActionPanel')
  const pickFolder = component(noteActionsFile, sheetMocks, 'MoveNotePicker', true)
  const switcherScreen = component(
    '../src/components/SpaceSwitcher.tsx',
    {
      ...common,
      'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 24, bottom: 24, left: 0, right: 0 }) },
      '../nav': { useNav: () => nav },
      './Drawer': {
        spaceSubtitle: drawerExports.spaceSubtitle,
        useOverlayTransition: (open) => ({ visible: open, reduceMotion: true })
      }
    },
    'SpaceSwitcher'
  )
  const optionsScreen = component('../src/screens/Home.tsx', homeMocks, 'SpaceOptions', true)
  const sheetScreen = component('../src/screens/Home.tsx', homeMocks, 'HomeActionSheet', true)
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
  const renderHome = () => screen.render({ ...props, scrollRequest })
  const noteActionsProps = () => {
    const tree = renderHome()
    const sheet = find(tree, (n) => n.type === 'NoteActionsSheet')
    const bar = tree.props.children.find((node) => node?.type === 'BrowsingBar')
    assert.ok(bar && tree.props.children.indexOf(sheet) > tree.props.children.indexOf(bar))
    return sheet.props
  }
  const renderList = () => find(renderHome(), (n) => n.type === 'FlatList').props
  const drawer = () => find(renderHome(), (n) => n.type === 'Drawer').props
  const switcherProps = () => find(renderHome(), (n) => n.type === 'SpaceSwitcher').props
  const switcher = () => switcherScreen.render(switcherProps())
  const optionsNode = () => nodes(renderHome()).find((n) => n.type?.name === 'SpaceOptions')
  const options = () => sheetScreen.render(optionsScreen.render(optionsNode().props).props)
  renderList()
  const mountCleanup = screen.effects()
  const resumeCleanup = resume.effects()
  await flush()
  assert.equal(keptLoadCount, 1)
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
  assert.match(text(home), /Up to date/)
  const syncStatus = control(home, 'Devices and sync. Up to date with connected devices.')
  assert.equal(syncStatus.props.style.minHeight, 48)
  syncStatus.props.onPress()
  assert.deepEqual(routes.pop(), ['devices'])
  syncStates = [{ spaceId: 'personal', state: 'no-peers' }]
  syncPoll()
  await flush()
  assert.match(text(renderHome()), /Waiting for your other devices/)
  const hamburger = control(home, 'Open Library')
  assert.equal(hamburger.props.style.minWidth, 48)
  assert.equal(hamburger.props.style.minHeight, 48)
  hamburger.props.onPress()
  assert.equal(drawer().open, true)
  assert.equal(switcher(), null)
  assert.equal(optionsNode(), undefined)
  assert.deepEqual(routes, [])
  assert.equal(back(), true)
  assert.equal(drawer().open, false)
  const libraryRoute = { name: 'home', params: { openLibrary: true } }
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

  const openFromNote = (instance = screen) => {
    nav.current = { name: 'home', params: { openLibrary: true, returnToNote: true } }
    const tree = instance.render({ ...props, scrollRequest })
    if (instance === screen) instance.effects()
    return find(tree, (node) => node.type === 'Drawer').props
  }
  let fromNote = openFromNote(component('../src/screens/Home.tsx', homeMocks))
  assert.equal(fromNote.open, true, 'the Library opens on the first render from a note')
  fromNote.onClose()
  assert.deepEqual(routes.pop(), ['pop'])
  openFromNote()
  assert.equal(drawer().open, true)
  assert.equal(back(), true)
  assert.deepEqual(routes.pop(), ['pop'])
  openFromNote()
  fromNote = drawer()
  fromNote.onOpenFolder('f1', 'Portugal')
  fromNote.onClose()
  assert.deepEqual(routes.splice(0), [
    ['folderNotes', { spaceId: 'personal', spaceName: 'Personal', folderId: 'f1', folderName: 'Portugal' }]
  ])
  openFromNote()
  drawer().onSelectSpace('personal')
  drawer().onClose()
  assert.deepEqual(routes, [])
  navigate(libraryRoute)

  renderList().ref.current = { scrollToOffset: (request) => scrolls.push(request) }
  assert.deepEqual(scrolls, [])
  scrollRequest++
  navigate(libraryRoute)
  assert.deepEqual(scrolls, [{ offset: 0, animated: true }])
  assert.equal(drawer().open, false)
  assert.equal(switcher(), null)
  assert.equal(optionsNode(), undefined)

  control(list.ListHeaderComponent, 'Browse folders').props.onPress()
  assert.deepEqual(routes.splice(0), [['folders', { spaceId: 'personal', spaceName: 'Personal' }]])
  assert.equal(drawer().open, false)
  assert.equal(switcher(), null)
  assert.equal(optionsNode(), undefined)

  find(renderHome(), (n) => n.props.onLayout).props.onLayout({ nativeEvent: { layout: { height: 64 } } })
  control(renderHome(), 'Switch space, Personal').props.onPress()
  assert.equal(drawer().open, false)
  assert.equal(optionsNode(), undefined)
  const dropdown = switcher()
  const menu = control(dropdown, 'Switch space')
  const anchor = find(dropdown, (n) => n.props.pointerEvents === 'box-none')
  const items = nodes(menu).filter((n) => n.props.accessibilityRole === 'menuitem')
  assert.equal(anchor.props.style[1].top, 92, 'popover clears the status inset and measured header')
  assert.equal(menu.props.accessibilityRole, 'menu')
  assert.equal(menu.props.style[0].borderRadius, 10)
  assert.deepEqual(
    items.map((n) => n.props.accessibilityLabel),
    ['Personal, Only you', 'Team, Editor', 'New space', 'Join a space']
  )
  assert.equal(items[0].props.style[0].minHeight, 56)
  assert.equal(items[0].props.accessibilityState.selected, true)
  assert.equal(items[1].props.accessibilityState.selected, false)
  assert.ok(nodes(items[0]).some((n) => n.type === 'LockKeyhole'))
  assert.ok(nodes(items[0]).some((n) => n.type === 'Check'))
  assert.ok(nodes(items[1]).some((n) => n.type === 'UsersRound'))
  assert.equal(items[0].props.onLongPress, undefined)
  items[1].props.onLongPress()
  assert.deepEqual(
    alerts.pop()[2].map(({ text }) => text),
    ['Share & members', 'Cancel']
  )
  assert.equal(selected, 'personal')
  items[1].props.onPress()
  renderHome()
  screen.effects()
  assert.equal(selected, 'team')
  assert.equal(reportedSpace, team)
  await flush()
  assert.equal(switcher(), null)
  assert.deepEqual(routes, [])
  assert.equal(drawer().open, false)

  const openSwitcher = (name = 'Team') => control(renderHome(), `Switch space, ${name}`).props.onPress()
  openSwitcher()
  assert.equal(control(switcher(), 'Team, Editor').props.accessibilityState.selected, true)
  control(switcher(), 'Dismiss space switcher').props.onPress()
  assert.equal(switcher(), null)
  openSwitcher()
  switcher().props.onRequestClose()
  assert.equal(switcher(), null)
  for (const [label, route] of [
    ['New space', 'createSpace'],
    ['Join a space', 'joinSpace']
  ]) {
    openSwitcher()
    control(switcher(), label).props.onPress()
    assert.equal(switcher(), null)
    assert.deepEqual(routes.splice(0), [[route]])
  }
  openSwitcher()
  control(switcher(), 'Personal, Only you').props.onPress()
  renderHome()
  screen.effects()
  await flush()
  assert.equal(selected, 'personal')

  control(renderHome(), 'Space options').props.onPress()
  const personalOptions = options()
  assert.match(text(personalOptions), /Personal/)
  assert.deepEqual(
    nodes(personalOptions)
      .filter((n) => n.props.accessibilityRole === 'menuitem')
      .map((n) => n.props.accessibilityLabel),
    ['New folder', 'Manage folders', 'Select notes']
  )
  control(personalOptions, 'Manage folders').props.onPress()
  assert.deepEqual(routes.splice(0), [['folders', { spaceId: 'personal', spaceName: 'Personal' }]])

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
  const menuButton = find(rowTree, (n) => n.props.accessibilityLabel?.startsWith('Actions for '))
  assert.ok(menuButton.props.style.minWidth >= 48)
  const notebook = { ...rowProps.note, name: 'Sketchbook', excerpt: 'Handwritten note' }
  const notebookRow = row.render({
    ...rowProps,
    note: notebook,
    onLongPress: (item) => routes.push(['actions', item])
  })
  assert.ok(nodes(notebookRow).some((n) => n.type === 'PenTool'))
  const notebookMenu = control(notebookRow, 'Actions for Sketchbook')
  assert.ok(nodes(notebookMenu).some((n) => n.type === 'MoreVertical'))
  notebookMenu.props.onPress()
  assert.deepEqual(routes.pop(), ['actions', notebook])
  assert.match(text(rowTree), /Travel › PortugalYou/)
  assert.ok(nodes(rowTree).some((n) => n.props.style?.[0]?.width === 8))
  const compact = row.render({ ...rowProps, compact: true, interactive: false })
  assert.equal(
    nodes(compact).some((n) => n.props.accessibilityLabel?.startsWith('Actions for ')),
    false
  )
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
  const activeNote = () => renderList().data.find((item) => item.note?.noteId === 'n99')?.note
  const renderActions = () => noteActions.render(noteActionsProps())
  const openActions = () => {
    find(row.render({ ...rowProps, note: activeNote() }), (n) =>
      n.props.accessibilityLabel?.startsWith('Actions for ')
    ).props.onPress()
    assert.equal(noteActionsProps().note, activeNote())
    assert.equal(noteActionsProps().spaceId, 'personal')
    assert.equal(noteActionsProps().writable, true)
    const action = find(renderActions(), (n) => n.type?.name === 'OpenNoteActions')
    const menu = component(noteActionsFile, sheetMocks, 'OpenNoteActions', true)
    return { menu, props: action.props, panel: menu.render(action.props) }
  }
  const pressAction = (panel, label) => find(panel, (n) => n.props.label === label).props.onPress()

  actionPanel.render(openActions().panel.props)
  assert.equal(sheetBack(), true)
  assert.equal(noteActionsProps().note, undefined)
  assert.deepEqual(noteWrites, [])

  pressAction(openActions().panel, 'Details')
  assert.equal(noteActionsProps().note, undefined)
  const details = find(renderActions(), (n) => n.type === 'NoteSheet')
  assert.equal(details.props.open, true)
  assert.equal(details.props.spaceId, 'personal')
  assert.equal(details.props.noteId, 'n99')
  details.props.onClose()
  assert.equal(
    nodes(renderActions()).some((n) => n.type === 'NoteSheet'),
    false
  )

  const moving = openActions()
  pressAction(moving.panel, 'Move')
  const picker = moving.menu.render(moving.props)
  assert.equal(picker.type.name, 'MoveNotePicker')
  pickFolder.render(picker.props)
  pickFolder.effects()
  await flush()
  pressAction(pickFolder.render(picker.props), 'Travel')
  await flush()
  assert.deepEqual(noteWrites.shift(), ['notes.move', { spaceId: 'personal', noteId: 'n99', folderId: 'root' }])
  assert.equal(activeNote().folderId, 'root')
  pressAction(openActions().panel, 'Pin')
  await flush()
  assert.deepEqual(noteWrites.shift(), ['notes.pin', { spaceId: 'personal', noteId: 'n99', pinned: true }])
  assert.equal(activeNote().pinned, true)

  pressAction(openActions().panel, 'Delete')
  // The place may still be loading when an action sheet opens.
  keptPlace = { spaceId: 'personal', noteId: 'n99' }
  assert.equal(noteActionsProps().note, undefined)
  assert.equal(alerts.at(-1)[0], 'Delete note')
  assert.deepEqual(noteWrites, [])
  alerts
    .at(-1)[2]
    .find((button) => button.text === 'Delete')
    .onPress()
  await flush()
  assert.deepEqual(noteWrites.shift(), ['notes.delete', { spaceId: 'personal', noteId: 'n99' }])
  assert.equal(activeNote(), undefined)
  assert.equal(keptPlace, null)
  assert.equal(undoDelay, 10000)
  assert.equal(undoEntry.notes[0].noteId, 'n99')
  await confirm.undoNoteDelete(undoEntry)
  await liveRefresh[0]()
  await flush()
  assert.deepEqual(noteWrites.shift(), ['notes.restore', { spaceId: 'personal', noteId: 'n99' }])
  assert.equal(activeNote().noteId, 'n99')
  assert.equal(keptPlace, null, 'Undo restores the note without restoring its place')
  pressAction(openActions().panel, 'Delete')
  alerts
    .at(-1)[2]
    .find((button) => button.text === 'Delete')
    .onPress()
  await flush()
  assert.equal(undoEntry.notes[0].noteId, 'n99')
  expireUndo()
  assert.equal(undoEntry, null)
  assert.equal(calls.filter(([method]) => method === 'notes.get').length, 0)

  const place = {
    spaceId: 'team',
    noteId: 'team-note',
    title: 'Trip to Lisbon',
    excerpt: 'Take the first ferry.',
    line: 8,
    keptAt: 42
  }
  const resumeCard = () => nodes(renderList().ListHeaderComponent).find((node) => node.type === 'ResumeCard')
  setKeptPlace(place)
  await flush()
  const visibleCard = card.render(resumeCard().props)
  assert.equal(selected, 'personal', 'the Resume card follows the reader across spaces')
  assert.match(text(visibleCard), /Keep my placeResumeTrip to LisbonTake the first ferry/)
  control(visibleCard, 'Resume Trip to Lisbon').props.onPress()
  assert.deepEqual(routes.pop(), ['editor', { spaceId: 'team', noteId: 'team-note', scrollTo: 8, resume: 42 }])
  const forget = control(visibleCard, 'Forget kept place')
  assert.equal(forget.props.style.width, 48)
  assert.equal(forget.props.style.height, 48)
  forget.props.onPress()
  assert.equal(resumeCard(), undefined)
  failResumeLookup = true
  setKeptPlace(place)
  await flush()
  assert.equal(keptPlace, place, 'a timeout preserves the saved place')
  failResumeLookup = false
  keptEvent('space.changed', { spaceId: 'team' })
  await flush()
  assert.ok(resumeCard(), 'Resume returns after the backend recovers')
  hideResumeFolder = true
  keptEvent('space.changed', { spaceId: 'team' })
  await flush()
  assert.equal(keptPlace, null, 'a successful lookup without the folder’s notes clears the saved place')
  hideResumeFolder = false
  setKeptPlace({ ...place, noteId: 'missing' })
  await flush()
  assert.equal(keptPlace, null)
  assert.equal(resumeCard(), undefined)
  setKeptPlace(place)
  await flush()
  teamNotes[0] = { ...teamNotes[0], deleted: true }
  keptEvent('space.changed', { spaceId: 'team' })
  await flush()
  assert.equal(keptPlace, null)
  assert.equal(resumeCard(), undefined)
  teamNotes[0] = { ...teamNotes[0], deleted: false }

  const enterSelection = () => {
    control(renderHome(), 'Space options').props.onPress()
    control(options(), 'Select notes').props.onPress()
  }
  const selectionHeader = () => header.render(find(renderHome(), (node) => node.type === 'SelectionHeader').props)
  const checkedRows = () => {
    const list = renderList()
    return list.data.filter((item) => item.kind === 'note').map((item) => list.renderItem({ item }).props)
  }
  enterSelection()
  assert.ok(!nodes(renderHome()).some((node) => node.type === 'BrowsingBar'))
  assert.ok(nodes(renderHome()).some((node) => node.type === 'SelectionBar'))
  assert.equal(text(selectionHeader()), '0 selected')
  const first = checkedRows()[0]
  const checkbox = find(row.render(first), (node) => node.props.accessibilityRole === 'checkbox')
  assert.equal(checkbox.props.accessibilityState.checked, false)
  assert.equal(checkbox.props.onLongPress, undefined)
  checkbox.props.onPress()
  assert.equal(text(selectionHeader()), '1 selected')
  assert.equal(checkedRows()[0].checked, true)
  assert.deepEqual(routes, [])
  control(selectionHeader(), 'Select all').props.onPress()
  assert.ok(checkedRows().every((props) => props.checked))
  control(selectionHeader(), 'Cancel selection').props.onPress()
  assert.ok(nodes(renderHome()).some((node) => node.type === 'BrowsingBar'))
  enterSelection()
  renderHome()
  assert.equal(back(), true)
  assert.ok(nodes(renderHome()).some((node) => node.type === 'BrowsingBar'))

  syncStates = [{ spaceId: 'personal', state: 'update-required' }]
  syncPoll()
  await flush()
  assert.match(text(renderHome()), /Update required/)
  find(renderList().ListHeaderComponent, (n) => n.type === 'UpdateRequired')
  const previousAccount = account
  account = { phraseSaved: false }
  find(renderList().ListHeaderComponent, (n) => n.type === 'PhraseReminder').props.onSave()
  assert.deepEqual(routes.pop(), ['phrase'])
  account = previousAccount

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

  const beforeApproval = spaces
  spaces = spaces.map((space) =>
    space.spaceId === 'personal' ? { ...space, writable: false, access: 'waiting' } : space
  )
  await emit('space.changed', { spaceId: 'personal' })
  assert.match(text(renderList().ListHeaderComponent), /Waiting for approval/)
  spaces = beforeApproval
  await emit('space.changed', { spaceId: 'personal' })
  assert.doesNotMatch(text(renderList().ListHeaderComponent), /Waiting for approval/)

  // A late response from the removed space cannot fill the fallback list.
  pendingNotes = new Promise((resolve) => {
    finishNotes = resolve
  })
  await emit('space.changed', { spaceId: 'personal' })
  pendingNotes = undefined
  setKeptPlace({ ...place, spaceId: 'personal', noteId: 'n98' })
  await flush()
  assert.ok(resumeCard())
  spaces = [team]
  await emit('spaces.changed')
  assert.equal(screenMemory.getNoteList('personal'), undefined)
  assert.equal(screenMemory.getWriterNames('personal'), undefined)
  assert.equal(resumeCard(), undefined)
  setKeptPlace(null)
  for (const cleanup of resumeCleanup) cleanup()
  assert.deepEqual(labels(renderList().data), ['Recent', 'team-note'])
  const fallbackCleanup = screen.effects()
  await flush()
  finishNotes([note('stale', false, 999)])
  await flush()
  list = renderList()
  assert.deepEqual(labels(list.data), ['Recent', 'team-note'])
  assert.equal(selected, 'team')
  assert.doesNotMatch(text(renderHome()), /Update required/)
  const openOptions = () => control(renderHome(), 'Space options').props.onPress()
  openOptions()
  assert.equal(drawer().open, false)
  assert.equal(switcher(), null)
  assert.equal(optionsNode().props.space, team)
  assert.deepEqual(
    nodes(options())
      .filter((n) => n.props.accessibilityRole === 'menuitem')
      .map((n) => n.props.accessibilityLabel),
    ['Share & members', 'New folder', 'Manage folders', 'Select notes']
  )
  control(options(), 'Share & members').props.onPress()
  assert.deepEqual(routes.pop(), ['members', { spaceId: 'team', spaceName: 'Team' }])
  assert.equal(optionsNode(), undefined)
  openOptions()
  control(options(), 'New folder').props.onPress()
  assert.deepEqual(routes.pop(), ['createFolder', { spaceId: 'team' }])
  openOptions()
  control(options(), 'Manage folders').props.onPress()
  assert.deepEqual(routes.pop(), ['folders', { spaceId: 'team', spaceName: 'Team' }])
  control(list.ListHeaderComponent, 'Browse folders').props.onPress()
  assert.deepEqual(routes.pop(), ['folders', { spaceId: 'team', spaceName: 'Team' }])
  assert.equal(drawer().open, false)

  account = { personId: 'another-person' }
  openOptions()
  control(options(), 'Leave space').props.onPress()
  assert.equal(leaveConfirmations.pop().name, 'Team')
  assert.equal(
    nodes(options()).some((n) => n.props.accessibilityLabel === 'Delete space'),
    false
  )
  control(options(), 'Dismiss space options').props.onPress()
  assert.equal(optionsNode(), undefined)
  account = { personId: 'owner' }
  openOptions()
  control(options(), 'Delete space').props.onPress()
  const deleteModal = find(options(), (n) => n.type === 'DeleteSpaceModal')
  assert.equal(deleteModal.props.spaceName, 'Team')
  deleteModal.props.onCancel()
  options().props.onRequestClose()
  assert.equal(optionsNode(), undefined)
  openSwitcher()
  control(switcher(), 'Team, Editor').props.onLongPress()
  const ownerActions = alerts.pop()[2]
  assert.deepEqual(
    ownerActions.map(({ text }) => text),
    ['Share & members', 'Delete space', 'Cancel']
  )
  ownerActions[1].onPress()
  const switcherDelete = find(switcher(), (n) => n.type === 'DeleteSpaceModal')
  assert.equal(switcherDelete.props.spaceName, 'Team')
  switcherDelete.props.onCancel()
  switcher().props.onRequestClose()
  assert.equal(drawer().open, false)

  for (const restriction of [{ writable: false }, { role: 'viewer' }]) {
    spaces = [{ ...team, ...restriction }]
    await emit('spaces.changed')
    if (restriction.writable === false) {
      const readonly = renderList()
      const readonlyRow = readonly.renderItem({ item: readonly.data.find((item) => item.kind === 'note') })
      assert.equal(readonlyRow.props.interactive, false)
      assert.equal(
        find(row.render(readonlyRow.props), (n) => n.props.accessibilityRole === 'button').props.onLongPress,
        undefined
      )
      assert.equal(noteActionsProps().writable, false)
      assert.equal(noteActionsProps().note, undefined)
    }
    openOptions()
    assert.equal(
      nodes(options()).some((n) => n.props.accessibilityLabel === 'New folder'),
      false
    )
    assert.equal(
      nodes(options()).some((n) => n.props.accessibilityLabel === 'Select notes'),
      false
    )
    control(options(), 'Manage folders').props.onPress()
    assert.deepEqual(routes.pop(), ['folders', { spaceId: 'team', spaceName: 'Team' }])
  }
  spaces = [team]
  await emit('spaces.changed')

  const previousTeamNotes = teamNotes
  teamNotes = []
  list.onRefresh()
  await flush()
  assert.match(text(renderList().ListEmptyComponent), /No notes yet\. Tap New note to write one\./)
  teamNotes = previousTeamNotes
  renderList().onRefresh()
  await flush()

  listFailure = true
  renderList().onRefresh()
  await flush()
  assert.deepEqual(labels(renderList().data), ['Recent', 'team-note'])
  find(renderHome(), (node) => node.type === 'ListLoadError')
  assert.equal(renderList().ListEmptyComponent, undefined)
  listFailure = false

  renderList().onScroll({ nativeEvent: { contentOffset: { y: 210 } } })
  teamNotes = [{ ...teamNotes[0], name: 'Changed', excerpt: 'New preview', updatedAt: 10 }, note('recent', false, 22)]
  nav.current = { name: 'home' }
  const remount = component('../src/screens/Home.tsx', homeMocks)
  const remounted = () => find(remount.render({ ...props, scrollRequest }), (node) => node.type === 'FlatList').props
  assert.deepEqual(labels(remounted().data), ['Recent', 'team-note'])
  assert.equal(remounted().contentOffset.y, 210)
  const remountCleanup = remount.effects()
  assert.deepEqual(labels(remounted().data), ['Recent', 'team-note'], 'refresh keeps the cached rows visible')
  await flush()
  assert.deepEqual(labels(remounted().data), ['Recent', 'recent', 'team-note'])
  assert.equal(remounted().data[2].note.name, 'Changed')
  assert.equal(remounted().data[2].note.excerpt, 'New preview')
  for (const cleanup of remountCleanup) cleanup()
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

  pendingNotes = null
  screenMemory.clearScreenMemory()
  catalogueFailure = true
  const fresh = component('../src/screens/Home.tsx', homeMocks)
  const freshTree = () => fresh.render({ ...props, scrollRequest })
  freshTree()
  fresh.effects()
  await flush()
  const retry = find(freshTree(), (node) => node.type === 'ListLoadError')
  assert.equal(find(freshTree(), (node) => node.type === 'FlatList').props.ListEmptyComponent, undefined)
  catalogueFailure = false
  listFailure = true
  retry.props.onRetry()
  await flush()
  freshTree()
  fresh.effects()
  await flush()
  find(freshTree(), (node) => node.type === 'ListLoadError')
  assert.equal(find(freshTree(), (node) => node.type === 'FlatList').props.ListEmptyComponent, undefined)
  listFailure = false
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
    if (method === 'notes.createText' || method === 'notes.inkCreate') {
      if (failCreate) throw new Error('Disk full')
      if (pendingCreate) return pendingCreate
      return { noteId: 'new' }
    }
    assert.fail(`Unexpected RPC ${method}`)
  }
  const noteHelpers = {}
  new Function('require', 'exports', compile(read('../src/newNote.ts')))((id) => {
    if (id === 'expo-file-system/legacy') return {}
    assert.equal(id, './api')
    return { call }
  }, noteHelpers)
  const { createNewNote } = noteHelpers

  const nav = { current: { name: 'home' } }
  const routes = []
  const alerts = []
  let homeReselects = 0
  nav.push = async (name, params, from) => {
    if (!from || from === nav.current) routes.push([name, params])
  }
  nav.reset = async (...args) => routes.push(args)
  let spaceEvents
  let catalogueEvent
  let undoSubscription
  let undoRestored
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
    './src/ai/settings': {},
    './src/settings': { useSetting: () => ['note'] },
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
    './src/components/NoteExporter': {},
    './src/theme': { useTheme: () => theme },
    './src/screens/FabMenu': { default: 'FabMenu', __esModule: true },
    './src/canWrite': { canWrite },
    './src/confirm': {
      subscribeNoteUndo: (listener) => {
        undoSubscription = listener
        return () => {}
      },
      undoNoteDelete: (entry) => {
        undoRestored = entry
        undoSubscription(null)
      }
    },
    './src/hooks/useLiveRefresh': { useLiveRefresh() {} },
    './src/hooks/useBackendEvent': {
      useBackendEvent: (name, listener) => {
        if (name === 'spaces.changed') catalogueEvent = listener
      }
    },
    './src/screenMemory': screenMemory,
    './src/currentSpace': { resolveCurrentSpace },
    './src/labels': { userMessage: (error) => error.message },
    './src/newNote': { createNewNote },
    './src/selectedSpace': { loadSelectedSpace: async () => remembered.spaceId }
  }
  const bar = component('../App.tsx', imports, 'TabBar', true)
  const visibility = component('../App.tsx', imports, 'showsTabBar', true)
  for (const route of ['home', 'search', 'today', 'folderNotes']) assert.equal(visibility.render(route), true)
  for (const route of ['editor', 'settings', 'folders']) assert.equal(visibility.render(route), false)
  const root = component(
    '../App.tsx',
    {
      ...imports,
      'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView', useSafeAreaInsets: () => ({ bottom: 24 }) },
      './src/deeplinks': { useDeepLinks() {} },
      './src/screens/Home': { default: 'Home', __esModule: true },
      './src/screens/FolderNotes': { default: 'FolderNotes', __esModule: true },
      './src/screens/JoinSpace': { default: 'JoinSpace', __esModule: true }
    },
    'Root',
    true
  )
  for (const [route, screen] of [
    ['home', 'Home'],
    ['folderNotes', 'FolderNotes']
  ]) {
    nav.current = { name: route }
    const layout = root.render()
    const footer = find(layout, (node) => node.type === screen).props.bottomBar
    assert.equal(footer.type.name, 'TabBar')
    assert.equal(footer.props.bottomInset, 24)
    assert.ok(!nodes(layout).includes(footer), 'The list screen controls which footer renders')
  }
  root.effects()
  catalogueEvent({ spaceId: 'team', access: 'person-removed' })
  assert.deepEqual(alerts.pop(), ['You no longer have access to this space.'])
  const deletion = { spaceId: 'personal', notes: [{ noteId: 'lisbon', name: 'Trip to Lisbon' }] }
  undoSubscription(deletion)
  nav.current = { name: 'home' }
  const browsing = find(root.render(), (node) => node.type === 'Home')
  assert.match(text(browsing.props.undoBar), /“Trip to Lisbon” deleted/)
  assert.ok(browsing.props.bottomBar)
  nav.current = { name: 'editor' }
  const editorLayout = root.render()
  assert.equal(
    text(find(editorLayout, (node) => node.props.accessibilityLiveRegion === 'polite')),
    '“Trip to Lisbon” deleted'
  )
  control(editorLayout, 'Undo').props.onPress()
  assert.equal(undoRestored, deletion)
  assert.ok(!nodes(root.render()).some((node) => node.props.accessibilityLabel === 'Undo'))

  const provider = component(
    '../src/nav.tsx',
    {
      'react-native': {},
      './updates': { useUpdaterLifecycle() {} }
    },
    'NavProvider'
  )
  const state = () => provider.render({ initial: 'home' }).props.value
  await state().push('joinSpace', { code: '11111111' })
  nav.current = state().current
  const firstJoin = find(root.render(), (node) => node.type === 'JoinSpace')
  await state().push('joinSpace', { code: '22222222' })
  nav.current = state().current
  const secondJoin = find(root.render(), (node) => node.type === 'JoinSpace')
  assert.notEqual(firstJoin.props.key, secondJoin.props.key, 'a second invite remounts the join form')
  assert.equal(secondJoin.props.key, state().current.key)
  await state().pop()
  assert.equal(state().current.key, firstJoin.props.key)

  await state().reset('home')
  const originatingHome = state().current
  const gate = Promise.withResolvers()
  const unregister = state().registerBeforePop(() => gate.promise)
  const pendingPush = state().push('editor', {}, originatingHome)
  unregister()
  await state().reset('search')
  gate.resolve(true)
  await pendingPush
  assert.equal(state().current.name, 'search', 'navigation rechecks the route when committing the push')

  nav.current = { name: 'home' }
  let homeSpace = personal
  const render = () => bar.render({ homeSpace, onHomeReselect: () => homeReselects++, bottomInset: 24 })
  const newButton = () => control(render(), 'New note').props
  assert.equal(render().props.style[1].minHeight, 88)
  assert.equal(control(render(), 'Spaces').props.accessibilityState.selected, true)
  assert.ok(nodes(control(render(), 'Spaces')).some((n) => n.props.style?.[1]?.backgroundColor === 'selected'))
  control(render(), 'Spaces').props.onPress()
  assert.equal(homeReselects, 1)
  assert.deepEqual(routes, [])
  control(render(), 'Spaces').props.onLongPress()
  assert.deepEqual(routes.pop(), ['home'])
  assert.equal(homeReselects, 1)
  control(render(), 'Today').props.onPress()
  assert.deepEqual(routes.pop(), ['today'])

  homeSpace = { ...personal, writable: false }
  assert.equal(newButton().accessibilityState.disabled, true)
  newButton().onPress()
  await flush()
  assert.deepEqual(calls, [])

  homeSpace = { ...personal, role: 'viewer' }
  assert.equal(newButton().accessibilityState.disabled, true)
  newButton().onPress()
  newButton().onLongPress()
  await flush()
  assert.deepEqual(calls, [])
  assert.equal(find(render(), (node) => node.type === 'FabMenu').props.visible, false)

  const switchRoute = async (name, params, remembered = false) => {
    nav.current = { name, params }
    assert.equal(newButton().disabled, !remembered, 'New note works at once in a folder of a remembered space')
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
  assert.equal(homeReselects, 1)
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
  assert.partialDeepStrictEqual(routes.pop(), [
    'editor',
    { spaceId: folderSpace.spaceId, noteId: 'folder-note', focus: 'body' }
  ])

  const late = Promise.withResolvers()
  pendingCreate = late.promise
  newButton().onPress()
  assert.equal(calls.at(-1)[0], 'notes.createText')
  await switchRoute('search')
  late.resolve({ noteId: 'late-folder-note' })
  await flush()
  assert.deepEqual(routes, [], 'a delayed New note leaves the new tab active')
  pendingCreate = undefined
  await switchRoute('folderNotes', { spaceId: folderSpace.spaceId, folderId: 'portugal' }, true)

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
  control(render(), 'Choose note type').props.onPress()
  menu().onPick('ink')
  await flush()
  assert.deepEqual(calls.splice(0), [
    ['folders.list', { spaceId: remembered.spaceId }],
    ['notes.inkCreate', { spaceId: remembered.spaceId, folderId: 'live', name: 'Untitled' }]
  ])
  assert.partialDeepStrictEqual(routes.pop(), ['editor', { noteId: 'new', ink: true }])
  newButton().onLongPress()
  menu().onPick('checklist')
  await flush()
  assert.deepEqual(calls.splice(0), [
    ['folders.list', { spaceId: remembered.spaceId }],
    ['notes.createText', { spaceId: remembered.spaceId, folderId: 'live', name: 'Checklist', text: '- [ ] ' }]
  ])
  assert.partialDeepStrictEqual(routes.pop(), ['editor', { spaceId: remembered.spaceId, noteId: 'new' }])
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
  assert.partialDeepStrictEqual(routes.pop(), ['editor', { spaceId: remembered.spaceId, noteId: 'new', focus: 'body' }])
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
  control(menuTree, 'Text note').props.onPress()
  control(menuTree, 'Handwritten note').props.onPress()
  control(menuTree, 'Quick checklist').props.onPress()
  control(menuTree, 'Close new note menu').props.onPress()
  menuTree.props.onRequestClose()
  assert.deepEqual(menuActions, ['note', 'ink', 'checklist', 'closed', 'closed'])
}

console.log('home-list.test: ok')
