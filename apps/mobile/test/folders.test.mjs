// Run the actual folder screens with controlled RPCs, native UI and timers.
import assert from 'node:assert/strict'
import { component, nodes, find, text, flush, compile, read } from './component-harness.mjs'
import * as screenMemory from '../src/screenMemory.ts'
import { canWrite } from '../src/canWrite.ts'
import { flattenFolders, folderTrail, indexFolderTree } from '../src/folderTree.ts'

class ApiError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}
const labels = {}
new Function('require', 'exports', compile(read('../src/labels.ts')))(() => ({ ApiError }), labels)
const theme = { colors: new Proxy({}, { get: () => 'theme-color' }), elevation: { raised: {}, overlay: {} } }
const alerts = []
const native = Object.fromEntries(
  [
    'ActivityIndicator',
    'View',
    'Text',
    'TextInput',
    'TouchableOpacity',
    'Pressable',
    'ScrollView',
    'FlatList',
    'KeyboardAvoidingView',
    'Modal'
  ].map((name) => [name, name])
)
Object.assign(native, {
  StyleSheet: { create: (s) => s, hairlineWidth: 1 },
  Platform: { OS: 'android' },
  Alert: { alert: (...args) => alerts.push(args) }
})
const scroll = {}
new Function('require', 'exports', compile(read('../src/listScroll.ts')))(() => screenMemory, scroll)
const common = {
  '../listScroll': scroll,
  '../screenMemory': screenMemory,
  '../components/ListLoadError': { ListLoadError: 'ListLoadError' },
  'react-native': native,
  'lucide-react-native': {},
  'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
  '../theme': { useTheme: () => theme },
  '../labels': labels,
  '../folderTree': { flattenFolders, folderTrail, indexFolderTree }
}
const folder = (folderId, parentId = null, order = 'a0', name = folderId) => ({
  folderId,
  parentId,
  order,
  name,
  deleted: false
})
const parent = folder('parent', null, 'Zz', 'Projects')
const child = folder('child', 'parent')
const other = folder('other', null, 'a0')
const list = (tree) => find(tree, (n) => n.type === 'FlatList').props
const matchesButton = (label) => (n) => n.props?.accessibilityRole === 'button' && n.props.accessibilityLabel === label
const hasButton = (tree, label) => nodes(tree).some(matchesButton(label))
const button = (tree, label) => find(tree, matchesButton(label))
const renderTreeRow = ({ renderItem, data }) => {
  const row = renderItem({ item: data[0] })
  return button(row.type(row.props), data[0].folder.name)
}

// Engine order uses raw order strings, then name and id. Flattening must keep
// that order within each level, including ties and children before their parent
// in the RPC array. Deleted ancestors must not promote their children to roots.
assert.deepEqual(
  flattenFolders([child, parent, other, folder('tie-a'), folder('tie-b')]).map((r) => [r.folder.folderId, r.depth]),
  [
    ['parent', 0],
    ['child', 1],
    ['other', 0],
    ['tie-a', 0],
    ['tie-b', 0]
  ]
)
assert.deepEqual(flattenFolders([{ ...parent, deleted: true }, child]), [])

// Viewers cannot create, rename, move or delete, even if a stale writable flag
// says true. No create buttons flash while spaces.list is still loading.
for (const role of ['viewer', 'editor']) {
  let space = { spaceId: 'team', writable: true, role, access: role === 'viewer' ? 'viewer' : 'edit' }
  let deleted = false
  let refresh
  let expireUndo
  const calls = []
  const pushes = []
  const screen = component('../src/screens/Folders.tsx', {
    ...common,
    '../nav': {
      useNav: () => ({
        current: { params: { spaceId: 'team' } },
        push: (...args) => pushes.push(args),
        pop() {},
        reset() {}
      })
    },
    '../hooks/useLiveRefresh': {
      useLiveRefresh: (cb) => {
        refresh = cb
      }
    },
    setTimeout: (cb) => {
      expireUndo = cb
      return 1
    },
    '../api': {
      call: async (method, params) => {
        calls.push({ method, params })
        if (method === 'spaces.list') return [space]
        if (method === 'folders.list') return deleted ? [other] : [parent, child, other]
        if (method === 'folders.delete') deleted = true
        else if (method === 'folders.restore') deleted = false
        else assert.fail(`Unexpected RPC ${method}`)
      }
    }
  })
  assert.equal(hasButton(screen.render(), 'New folder'), false)
  screen.effects()
  await flush()
  let tree = screen.render()
  let props = list(tree)
  const row = renderTreeRow(props)
  assert.equal(typeof row.props.onLongPress, role === 'viewer' ? 'undefined' : 'function')
  assert.equal(hasButton(tree, 'New folder'), role !== 'viewer')
  assert.equal(hasButton(props.ListEmptyComponent, 'New folder'), role !== 'viewer')
  if (role === 'viewer') {
    assert.match(text(props.ListHeaderComponent), /Ask an admin to let you edit/)
    row.props.onPress()
    assert.equal(pushes.at(-1)[0], 'folderNotes')
    assert.equal(
      calls.some((c) => /folders\.(create|update|delete)/.test(c.method)),
      false
    )
    continue
  }
  row.props.onLongPress()
  assert.deepEqual(
    alerts.at(-1)[2].map((b) => b.text),
    ['Rename', 'Move', 'Delete']
  )
  alerts
    .at(-1)[2]
    .find((b) => b.text === 'Delete')
    .onPress()
  assert.equal(alerts.at(-1)[1], 'Delete “Projects” with its subfolders and notes? You can undo this.')
  alerts
    .at(-1)[2]
    .find((b) => b.text === 'Delete')
    .onPress()
  await flush()
  assert.deepEqual(calls.find((c) => c.method === 'folders.delete').params, { spaceId: 'team', folderId: 'parent' })
  tree = screen.render()
  assert.deepEqual(
    list(tree).data.map((r) => r.folder.folderId),
    ['other']
  )
  await button(tree, 'Undo').props.onPress()
  await flush()
  assert.deepEqual(calls.find((c) => c.method === 'folders.restore').params, { spaceId: 'team', folderId: 'parent' })
  tree = screen.render()
  assert.deepEqual(
    list(tree).data.map((r) => r.folder.folderId),
    ['parent', 'child', 'other']
  )
  assert.equal(hasButton(tree, 'Undo'), false)
  // The existing five-second snackbar pattern still expires.
  props = list(tree)
  renderTreeRow(props).props.onLongPress()
  alerts
    .at(-1)[2]
    .find((b) => b.text === 'Delete')
    .onPress()
  alerts
    .at(-1)[2]
    .find((b) => b.text === 'Delete')
    .onPress()
  await flush()
  expireUndo()
  assert.equal(hasButton(screen.render(), 'Undo'), false)
  space = { ...space, role: 'viewer', access: 'viewer' }
  refresh()
  await flush()
  tree = screen.render()
  assert.equal(hasButton(tree, 'New folder'), false)
  assert.equal(renderTreeRow(list(tree)).props.onLongPress, undefined)
  assert.match(text(list(tree).ListHeaderComponent), /Ask an admin to let you edit/)

  space = { ...space, role: 'editor', access: 'removed' }
  refresh()
  await flush()
  tree = screen.render()
  assert.equal(hasButton(tree, 'New folder'), false)
  assert.match(text(list(tree).ListHeaderComponent), /then link it again.*hasn’t synced will be lost/)

  space = { ...space, access: 'edit' }
  refresh()
  await flush()
  tree = screen.render()
  assert.equal(hasButton(tree, 'New folder'), true)
  assert.equal(list(tree).ListHeaderComponent, undefined)
}

// Both create and rename validate the desktop rules and retain the exact input
// and screen on engine refusals. Direct navigation cannot bypass viewer gating.
for (const renaming of [false, true]) {
  let space = { spaceId: 'team', writable: true, role: 'editor' }
  let refusal = 'NAME_TAKEN'
  let refresh
  let pops = 0
  const calls = []
  const screen = component('../src/screens/CreateFolder.tsx', {
    ...common,
    '../nav': {
      useNav: () => ({
        current: { params: { spaceId: 'team', ...(renaming ? { folderId: 'parent', name: 'Projects' } : {}) } },
        pop: () => {
          pops++
        }
      })
    },
    '../hooks/useLiveRefresh': {
      useLiveRefresh: (cb) => {
        refresh = cb
      }
    },
    '../api': {
      call: async (method, params) => {
        if (method === 'spaces.list') return [space]
        calls.push({ method, params })
        if (refusal) throw new ApiError(refusal)
      }
    }
  })
  const label = renaming ? 'Save' : 'Create'
  assert.equal(hasButton(screen.render(), label), false)
  screen.effects()
  await flush()
  const input = () => find(screen.render(), (n) => n.type === 'TextInput')
  for (const value of ['', '   ', 'a'.repeat(201), ...'/\\:*?"<>|\u0001\u007f'.split('')]) {
    input().props.onChangeText(value)
    const tree = screen.render()
    assert.equal(button(tree, label).props.disabled, true, JSON.stringify(value))
    await button(tree, label).props.onPress()
  }
  assert.equal(calls.length, 0)
  for (const code of ['NAME_TAKEN', 'NOT_WRITABLE']) {
    refusal = code
    const value = '  ' + 'a'.repeat(200) + '  '
    input().props.onChangeText(value)
    assert.equal(button(screen.render(), label).props.disabled, false)
    await button(screen.render(), label).props.onPress()
    assert.equal(input().props.value, value)
    assert.ok(text(screen.render()).includes(labels.errorMessages[code]))
    assert.equal(pops, 0)
    assert.deepEqual(calls.at(-1), {
      method: renaming ? 'folders.update' : 'folders.create',
      params: { spaceId: 'team', name: 'a'.repeat(200), ...(renaming ? { folderId: 'parent' } : {}) }
    })
  }
  refusal = null
  input().props.onChangeText('Corrected')
  assert.equal(text(screen.render()).includes(labels.errorMessages.NOT_WRITABLE), false)
  await button(screen.render(), label).props.onPress()
  assert.equal(pops, 1)
  space = { ...space, access: 'removed' }
  refresh()
  await flush()
  assert.equal(hasButton(screen.render(), label), false)
  assert.equal(input().props.editable, false)
  assert.match(text(screen.render()), /This device was removed/)
  space = { ...space, role: 'viewer', access: 'viewer' }
  refresh()
  await flush()
  assert.equal(input().props.editable, false)
  assert.match(text(screen.render()), /Ask an admin to let you edit/)
}

const folderControl = (tree, label) => find(tree, (n) => n.props.accessibilityLabel === label)
const renderRows = (props) => props.data.map((item) => props.renderItem({ item }))

// Each folder has a distinct route key and list cache.
{
  const nav = {
    current: {
      name: 'folderNotes',
      params: { spaceId: 'team', spaceName: 'Family', folderId: 'parent', folderName: 'Projects' }
    }
  }
  const screen = component('../src/screens/FolderNotes.tsx', {
    ...common,
    '../nav': { useNav: () => nav },
    '../confirm': {},
    '../canWrite': { canWrite },
    '../components/NoteActionsSheet': {},
    '../noteActions': {},
    '../components/NoteRow': {},
    '../components/SelectionBar': {},
    '../hooks/useLiveRefresh': {},
    '../api': {}
  })
  const root = screen.render()
  nav.current.params = { ...nav.current.params, folderId: 'child', folderName: 'Bookings' }
  const nested = screen.render()
  assert.notEqual(root.props.key, nested.props.key)
  assert.equal(nested.props.folderId, 'child')
}

// FolderNotes sends alive note summaries, paths and density to the shared NoteRow.
{
  const calls = []
  const opened = []
  const resets = []
  let pops = 0
  let back
  let liveRefresh
  let expireUndo
  let undoEntry
  let notesUnavailable = false
  let spaces = [{ spaceId: 'team', name: 'Family', writable: true, role: 'editor' }]
  const note = (noteId, name, updatedAt, createdAt, fields) => ({
    noteId,
    name,
    folderId: 'child',
    deleted: false,
    pinned: false,
    updatedAt,
    createdAt,
    ...fields
  })
  let summaries = [
    note('legacy', 'Cedar', 20, undefined, { excerpt: '' }),
    note('current', 'Beta', 80, 1, { excerpt: 'Stored preview', updatedBy: 'laptop' }),
    note('newer', 'Alpha', 40, 30),
    note('pinned', 'Zulu', 5, 2, { pinned: true }),
    note('deleted', 'Hidden', 95, 90, { deleted: true })
  ]
  let treeFolders = [
    parent,
    { ...child, name: 'Portugal' },
    folder('booking', 'child', 'a0', 'Bookings'),
    folder('deep', 'booking'),
    { ...folder('removed', 'child'), deleted: true },
    other
  ]
  const nav = {
    push: (...args) => opened.push(args),
    pop: () => {
      pops++
    },
    reset: (...args) => resets.push(args)
  }
  const clearedPlaces = []
  let keptNoteId = 'newer'
  let deleteFailure = null
  let moveFailure = null
  const call = async (method, params) => {
    calls.push([method, params])
    if (method === 'notes.list') {
      if (spaces?.length === 0) throw new Error('Space removed')
      if (notesUnavailable) throw new Error('Notes unavailable')
      return summaries.filter((note) => !params.folderId || note.folderId === params.folderId)
    }
    if (method === 'spaces.list') {
      if (spaces === null) throw new Error('Unavailable')
      return spaces
    }
    if (method === 'folders.list') return treeFolders
    if (method === 'members.list') {
      return { persons: [{ personId: 'mira', displayName: 'Mira' }], devices: [{ writer: 'laptop', person: 'mira' }] }
    }
    if (method === 'notes.pin') {
      summaries = summaries.map((n) => (n.noteId === params.noteId ? { ...n, pinned: params.pinned } : n))
      return
    }
    if (method === 'notes.delete' || method === 'notes.restore') {
      if (method === 'notes.delete' && params.noteId === deleteFailure) throw new Error('Delete failed')
      summaries = summaries.map((n) => (n.noteId === params.noteId ? { ...n, deleted: method === 'notes.delete' } : n))
      return
    }
    if (method === 'notes.move') {
      if (params.noteId === moveFailure) throw new ApiError('NOT_FOUND')
      summaries = summaries.map((n) => (n.noteId === params.noteId ? { ...n, folderId: params.folderId } : n))
      return
    }
    assert.fail(`Unexpected RPC ${method}`)
  }
  let confirmBeforeDelete = true
  const confirm = {}
  const confirmMocks = {
    'react-native': common['react-native'],
    './api': { call },
    './deeplinkParse': {},
    './keptPlace': {
      loadKeptPlace: async () => {},
      clearKeptPlace: (spaceId, noteId) => {
        clearedPlaces.push({ spaceId, noteId })
        if (keptNoteId === noteId) keptNoteId = null
      }
    },
    './labels': { userMessage: String },
    './settings': { getSetting: () => confirmBeforeDelete }
  }
  new Function('require', 'exports', 'setTimeout', 'clearTimeout', compile(read('../src/confirm.ts')))(
    (id) => {
      assert.ok(id in confirmMocks, 'Missing mock for ' + id)
      return confirmMocks[id]
    },
    confirm,
    (callback, delay) => {
      assert.equal(delay, 10000)
      expireUndo = callback
      return 1
    },
    () => {}
  )
  confirm.subscribeNoteUndo((entry) => {
    undoEntry = entry
    if (entry) screenMemory.forgetDeletedNotes(entry.spaceId, new Set(entry.notes.map((note) => note.noteId)))
  })
  const undo = async () => {
    await confirm.undoNoteDelete(undoEntry)
    await liveRefresh()
  }
  const sheetMocks = {
    ...common,
    'react-native-safe-area-context': {},
    '../confirm': confirm,
    '../noteActions': {},
    '../nav': { useNav: () => nav },
    '../api': { call },
    './NoteSheet': {}
  }
  const menu = component('../src/components/NoteActionsSheet.tsx', sheetMocks, 'OpenNoteActions', true)
  const picker = component('../src/components/NoteActionsSheet.tsx', sheetMocks, 'MoveNotePicker', true)
  const selectionFile = '../src/components/SelectionBar.tsx'
  const selectionMocks = {
    ...common,
    '../api': { call },
    '../confirm': confirm,
    '../settings': { getSetting: () => confirmBeforeDelete }
  }
  const selection = component(selectionFile, selectionMocks, 'useNoteSelection')
  const selectionBar = component(selectionFile, selectionMocks, 'SelectionBar')
  const selectionHeader = component(selectionFile, selectionMocks, 'SelectionHeader')
  const screen = component(
    '../src/screens/FolderNotes.tsx',
    {
      ...common,
      'lucide-react-native': {},
      '../nav': {
        useNav: () => nav,
        useBackHandler: (cb) => {
          back = cb
        }
      },
      '../confirm': confirm,
      '../canWrite': { canWrite },
      '../components/NoteActionsSheet': { NoteActionsSheet: 'NoteActionsSheet', MoveNotePicker: 'MoveNotePicker' },
      '../noteActions': {
        setNotePinned: (spaceId, note) => call('notes.pin', { spaceId, noteId: note.noteId, pinned: !note.pinned })
      },
      '../components/NoteRow': { NoteRow: 'NoteRow' },
      '../components/SelectionBar': {
        SelectionBar: 'SelectionBar',
        SelectionHeader: 'SelectionHeader',
        useNoteSelection: selection.render,
        applyToNotes: (notes, update) => Promise.all(notes.map(update))
      },
      '../hooks/useLiveRefresh': {
        useLiveRefresh: (cb) => {
          liveRefresh = cb
        }
      },
      '../api': { call }
    },
    'FolderNotesList',
    true
  )

  const render = () =>
    screen.render({
      spaceId: 'team',
      spaceName: 'Family',
      folderId: 'child',
      folderName: 'Portugal',
      bottomBar: { type: 'BrowsingBar', props: {} }
    })
  const route = render()
  assert.equal(list(route).ListEmptyComponent.type, 'ActivityIndicator')
  screen.effects()
  await flush()
  let tree = render()
  let props = list(tree)
  assert.equal(props.refreshing, false)
  const breadcrumb = find(tree, (n) => n.props.ellipsizeMode === 'middle')
  assert.equal(text(breadcrumb), 'Family › Projects')
  assert.equal(breadcrumb.props.numberOfLines, 1)
  assert.ok(text(props.ListHeaderComponent).includes('Portugal4 notes · 1 folderBookings'))
  assert.equal(props.ListEmptyComponent.props.children[0], 'No notes in this folder yet.')
  assert.ok(!text([tree, props.ListHeaderComponent, props.ListEmptyComponent]).includes('New note'))
  assert.deepEqual(
    nodes(props.ListHeaderComponent)
      .filter((n) => n.props.accessibilityLabel?.startsWith('Open folder'))
      .map((n) => n.props.accessibilityLabel),
    ['Open folder Bookings']
  )
  folderControl(props.ListHeaderComponent, 'Open folder Bookings').props.onPress()
  assert.deepEqual(opened.pop(), [
    'folderNotes',
    { spaceId: 'team', spaceName: 'Family', folderId: 'booking', folderName: 'Bookings' }
  ])
  folderControl(tree, 'Back').props.onPress()
  assert.equal(pops, 1)

  let rows = renderRows(props)
  assert.deepEqual(
    rows.map((row) => row.props.note.noteId),
    ['pinned', 'current', 'newer', 'legacy']
  )
  assert.ok(
    rows.every(
      (row) =>
        row.type === 'NoteRow' &&
        row.props.folderName === 'Projects › Portugal' &&
        row.props.interactive &&
        !row.props.compact &&
        !('spaceId' in row.props)
    )
  )
  assert.equal(rows[1].props.note.excerpt, 'Stored preview')
  assert.equal(rows[1].props.writerName, 'Mira')
  assert.equal(rows[3].props.note.excerpt, '')
  assert.deepEqual(calls, [
    ['notes.list', { spaceId: 'team', folderId: 'child' }],
    ['folders.list', { spaceId: 'team' }],
    ['spaces.list', {}],
    ['members.list', { spaceId: 'team' }]
  ])
  rows[1].props.onOpen()
  assert.deepEqual(opened.pop(), ['editor', { spaceId: 'team', noteId: 'current' }])

  folderControl(props.ListHeaderComponent, 'Sort by Last edited').props.onPress()
  tree = render()
  assert.equal(folderControl(tree, 'Last edited').props.accessibilityState.checked, true)
  find(tree, (n) => n.type === 'Modal').props.onRequestClose()
  assert.equal(
    nodes(render()).some((n) => n.type === 'Modal'),
    false
  )
  folderControl(list(render()).ListHeaderComponent, 'Sort by Last edited').props.onPress()
  folderControl(render(), 'Title A–Z').props.onPress()
  props = list(render())
  assert.deepEqual(
    props.data.map((n) => n.noteId),
    ['pinned', 'newer', 'current', 'legacy']
  )
  assert.equal(props.renderItem({ item: props.data[2] }), rows[1])
  folderControl(props.ListHeaderComponent, 'Sort by Title A–Z').props.onPress()
  folderControl(render(), 'Created').props.onPress()
  props = list(render())
  assert.deepEqual(
    props.data.map((n) => n.noteId),
    ['pinned', 'newer', 'legacy', 'current']
  )
  folderControl(props.ListHeaderComponent, 'List density: Comfortable').props.onPress()
  props = list(render())
  assert.equal(folderControl(props.ListHeaderComponent, 'List density: Compact').props.accessibilityState.checked, true)
  rows = renderRows(props)
  assert.ok(rows.every((row) => row.props.compact))
  assert.equal(calls.length, 4)

  rows[0].props.onTogglePin()
  await flush()
  props = list(render())
  assert.deepEqual(calls.at(-1), ['notes.pin', { spaceId: 'team', noteId: 'pinned', pinned: false }])
  assert.deepEqual(
    props.data.map((n) => n.noteId),
    ['newer', 'legacy', 'pinned', 'current']
  )
  renderRows(props)[0].props.onDelete()
  assert.equal(alerts.at(-1)[0], 'Delete note')
  assert.equal(
    list(render()).data.some((note) => note.noteId === 'newer'),
    true
  )
  alerts
    .at(-1)[2]
    .find(({ text }) => text === 'Delete')
    .onPress()
  await flush()
  assert.equal(undoEntry.notes[0].name, 'Alpha')
  assert.equal(keptNoteId, null)
  assert.deepEqual(clearedPlaces.splice(0), [{ spaceId: 'team', noteId: 'newer' }])
  assert.equal(
    list(render()).data.some((n) => n.noteId === 'newer'),
    false
  )
  await undo()
  assert.ok(calls.some(([method, params]) => method === 'notes.restore' && params.noteId === 'newer'))
  assert.equal(
    list(render()).data.some((n) => n.noteId === 'newer'),
    true
  )

  const sheetProps = () => {
    const tree = render()
    const sheet = find(tree, (node) => node.type === 'NoteActionsSheet')
    const bar = tree.props.children.find((node) => node?.type === 'BrowsingBar')
    assert.ok(bar && tree.props.children.indexOf(sheet) > tree.props.children.indexOf(bar))
    return sheet.props
  }
  const openMenu = () => {
    renderRows(list(render()))[0].props.onLongPress()
    const props = sheetProps()
    assert.ok(props.note)
    return props
  }
  const first = openMenu()
  assert.equal(first.note.noteId, 'newer')
  assert.equal(first.onRename, undefined)
  first.onClose()
  assert.equal(sheetProps().note, undefined)

  const selected = openMenu()
  let options = menu.render(selected)
  find(options, (node) => node.props.label === 'Move').props.onPress()
  options = menu.render(selected)
  assert.equal(options.type.name, 'MoveNotePicker')
  picker.render(options.props)
  picker.effects()
  await flush()
  const choices = picker.render(options.props)
  assert.ok(nodes(choices).every((node) => node.props.accessibilityLabel !== 'Move to Projects › Portugal'))
  folderControl(choices, 'Move to other').props.onPress()
  await flush()
  assert.ok(
    calls.some(
      ([method, params]) => method === 'notes.move' && params.noteId === 'newer' && params.folderId === 'other'
    )
  )
  assert.equal(sheetProps().note, undefined)

  confirmBeforeDelete = false
  const deleting = openMenu()
  const deleteMenu = component('../src/components/NoteActionsSheet.tsx', sheetMocks, 'OpenNoteActions', true)
  const alertCount = alerts.length
  find(deleteMenu.render(deleting), (node) => node.props.label === 'Delete').props.onPress()
  await flush()
  assert.equal(alerts.length, alertCount, 'Folder list shares the delete setting with swipe')
  assert.ok(undoEntry)
  assert.equal(
    list(render()).data.some((note) => note.noteId === deleting.note.noteId),
    false
  )
  assert.equal(back(), false)
  assert.ok(undoEntry, 'Back leaves Undo available on the next screen')
  renderRows(list(render()))[0].props.onDelete()
  await flush()
  assert.ok(undoEntry)
  expireUndo()
  assert.equal(undoEntry, null)

  const isSelecting = () => nodes(render()).some((node) => node.type === 'SelectionBar')
  const select = () => folderControl(render(), 'Select').props.onPress()
  const header = () => selectionHeader.render(find(render(), (node) => node.type === 'SelectionHeader').props)
  const bar = () => selectionBar.render(find(render(), (node) => node.type === 'SelectionBar').props)
  const toggleRow = (id) => {
    const props = renderRows(list(render())).find((row) => row.props.note.noteId === id).props
    props.onOpen(props.note)
  }
  assert.ok(nodes(render()).some((node) => node.type === 'BrowsingBar'))
  select()
  assert.ok(isSelecting())
  assert.equal(folderControl(bar(), 'Pin').props.disabled, true)
  assert.equal(folderControl(bar(), 'Delete').props.disabled, true)
  assert.equal(folderControl(bar(), 'Move').props.disabled, true)
  folderControl(header(), 'Select all').props.onPress()
  assert.ok(renderRows(list(render())).every((row) => row.props.checked))
  folderControl(bar(), 'Pin').props.onPress()
  await flush()
  assert.ok(!isSelecting())
  assert.ok(list(render()).data.every((note) => note.pinned))
  select()
  folderControl(header(), 'Select all').props.onPress()
  folderControl(bar(), 'Unpin').props.onPress()
  await flush()
  assert.ok(!isSelecting())
  assert.ok(list(render()).data.every((note) => !note.pinned))

  // Restore a second note so the bulk delete can exercise confirmation and batch Undo.
  const locallyDeleted = summaries.find((note) => note.deleted && note.noteId !== 'deleted')
  await call('notes.restore', { spaceId: 'team', noteId: locallyDeleted.noteId })
  await liveRefresh()
  // Both notes use one folder choice. Cancelling the picker leaves the selection intact.
  select()
  folderControl(header(), 'Select all').props.onPress()
  const movingIds = list(render()).data.map((note) => note.noteId)
  assert.ok(movingIds.length > 1)
  const selectedPicker = () => find(render(), (node) => node.type === 'MoveNotePicker').props
  folderControl(bar(), 'Move').props.onPress()
  assert.equal(selectedPicker().spaceId, 'team')
  assert.equal(selectedPicker().currentFolder, 'child')
  selectedPicker().onClose()
  assert.ok(renderRows(list(render())).every((row) => row.props.checked))
  folderControl(bar(), 'Move').props.onPress()
  const bulkPicker = component('../src/components/NoteActionsSheet.tsx', sheetMocks, 'MoveNotePicker')
  bulkPicker.render(selectedPicker())
  bulkPicker.effects()
  await flush()
  const callIndex = calls.length
  const bulkChoices = bulkPicker.render(selectedPicker())
  assert.equal(bulkChoices.props.title, 'Move notes')
  folderControl(bulkChoices, 'Move to other').props.onPress()
  await flush()
  assert.deepEqual(
    calls.slice(callIndex).filter(([method]) => method === 'notes.move'),
    movingIds.map((noteId) => ['notes.move', { spaceId: 'team', noteId, folderId: 'other' }])
  )
  assert.equal(list(render()).data.length, 0, 'the source folder refreshes after Move')
  assert.ok(!isSelecting())
  assert.ok(nodes(render()).some((node) => node.type === 'BrowsingBar'))

  for (const noteId of movingIds) await call('notes.move', { spaceId: 'team', noteId, folderId: 'child' })
  await liveRefresh()
  moveFailure = movingIds[0]
  select()
  folderControl(header(), 'Select all').props.onPress()
  folderControl(bar(), 'Move').props.onPress()
  selectedPicker().onMove('other')
  await flush()
  assert.match(alerts.at(-1)[0], /move the selected notes/)
  assert.equal(alerts.at(-1)[1], labels.errorMessages.NOT_FOUND)
  assert.deepEqual(
    list(render()).data.map((note) => note.noteId),
    [moveFailure]
  )
  moveFailure = null
  for (const noteId of movingIds) await call('notes.move', { spaceId: 'team', noteId, folderId: 'child' })
  await liveRefresh()
  clearedPlaces.splice(0)
  keptNoteId = 'legacy'
  confirmBeforeDelete = true
  select()
  const selectedIds = list(render()).data.map((note) => note.noteId)
  folderControl(header(), 'Select all').props.onPress()
  toggleRow(selectedIds[0])
  assert.ok(!renderRows(list(render()))[0].props.checked)
  toggleRow(selectedIds[0])
  folderControl(bar(), 'Delete').props.onPress()
  assert.equal(alerts.at(-1)[1], `Delete ${selectedIds.length} notes?`)
  assert.deepEqual(clearedPlaces, [])
  alerts
    .at(-1)[2]
    .find(({ text }) => text === 'Delete')
    .onPress()
  await flush()
  assert.ok(!isSelecting())
  assert.equal(list(render()).data.length, 0)
  assert.deepEqual(
    clearedPlaces,
    selectedIds.map((noteId) => ({ spaceId: 'team', noteId }))
  )
  assert.equal(keptNoteId, null)
  assert.equal(undoEntry.notes.length, selectedIds.length)
  await undo()
  assert.deepEqual(
    list(render()).data.map((note) => note.noteId),
    selectedIds
  )
  assert.equal(keptNoteId, null)

  confirmBeforeDelete = false
  deleteFailure = selectedIds[0]
  select()
  folderControl(header(), 'Select all').props.onPress()
  folderControl(bar(), 'Delete').props.onPress()
  await flush()
  assert.ok(!isSelecting())
  assert.equal(alerts.at(-1)[0], 'Couldn’t delete the selected notes')
  assert.deepEqual(
    list(render()).data.map((note) => note.noteId),
    [deleteFailure]
  )
  await undo()
  assert.deepEqual(
    list(render()).data.map((note) => note.noteId),
    selectedIds
  )

  select()
  assert.ok(isSelecting())
  spaces = [{ ...spaces[0], role: 'viewer' }]
  list(render()).onRefresh()
  assert.equal(list(render()).refreshing, true)
  await flush()
  props = list(render())
  assert.equal(props.refreshing, false)
  assert.ok(text(props.ListHeaderComponent).includes('This space is read-only on this device.'))
  assert.ok(renderRows(props).every((row) => !row.props.interactive))
  assert.ok(!isSelecting())
  assert.ok(!hasButton(render(), 'Select'))
  spaces = null
  await liveRefresh()
  assert.ok(list(render()).data.length > 0)
  assert.ok(renderRows(list(render())).every((row) => !row.props.interactive))
  assert.deepEqual(resets, [])
  spaces = [{ spaceId: 'team', name: 'Family', writable: true, role: 'editor' }]
  notesUnavailable = true
  await liveRefresh()
  find(render(), (node) => node.type === 'ListLoadError')
  assert.equal(list(render()).ListEmptyComponent, undefined)
  assert.ok(list(render()).data.length > 0, 'a failed refresh retains the folder notes')
  notesUnavailable = false
  list(render()).onScroll({ nativeEvent: { contentOffset: { y: 127 } } })
  assert.equal(screenMemory.getListScroll('team', 'child'), 127)

  const liveFolders = treeFolders
  treeFolders = treeFolders.filter(({ folderId }) => folderId !== 'child')
  const liveSpaces = spaces
  spaces = null
  await liveRefresh()
  assert.deepEqual(resets, [], 'a failed space check leaves the cached folder open')
  find(render(), (node) => node.type === 'ListLoadError')
  spaces = liveSpaces
  await liveRefresh()
  assert.deepEqual(resets.splice(0), [['home']], 'a successful refresh leaves a deleted folder route')
  treeFolders = liveFolders
  spaces = []
  await liveRefresh()
  assert.deepEqual(resets, [['home']])
}

// All notes uses the space breadcrumb, includes top-level folders and omits folderId from the RPC.
{
  const calls = []
  let summaries = []
  let notesUnavailable = true
  const makeScreen = () =>
    component(
      '../src/screens/FolderNotes.tsx',
      {
        ...common,
        'lucide-react-native': {},
        '../nav': { useNav: () => ({}), useBackHandler() {} },
        '../confirm': { noteUndoForSpace: () => () => {} },
        '../canWrite': { canWrite },
        '../components/NoteActionsSheet': { NoteActionsSheet: 'NoteActionsSheet' },
        '../noteActions': {},
        '../components/NoteRow': { NoteRow: 'NoteRow' },
        '../components/SelectionBar': { useNoteSelection: () => ({ ids: null }) },
        '../hooks/useLiveRefresh': { useLiveRefresh() {} },
        '../api': {
          call: async (method, params) => {
            calls.push([method, params])
            if (method === 'notes.list') {
              if (notesUnavailable) throw new Error('Notes unavailable')
              return summaries
            }
            if (method === 'members.list') return { persons: [], devices: [] }
            if (method === 'folders.list') return [parent, child, other]
            if (method === 'spaces.list') return [{ spaceId: 'team', name: 'Family', writable: true }]
            assert.fail(`Unexpected RPC ${method}`)
          }
        }
      },
      'FolderNotesList',
      true
    )
  const screen = makeScreen()
  const render = (instance = screen) =>
    instance.render({ spaceId: 'team', spaceName: '', folderId: null, folderName: null })
  render()
  screen.effects()
  await flush()
  const retry = find(render(), (node) => node.type === 'ListLoadError')
  assert.equal(list(render()).ListEmptyComponent, undefined)
  notesUnavailable = false
  retry.props.onRetry()
  await flush()
  const tree = render()
  const props = list(tree)
  assert.equal(text(find(tree, (n) => n.props.ellipsizeMode === 'middle')), 'Family')
  assert.ok(text(props.ListHeaderComponent).includes('All notes0 notes · 2 folders'))
  assert.equal(text(props.ListEmptyComponent), 'No notes in this space yet.')
  assert.ok(!text([tree, props.ListHeaderComponent, props.ListEmptyComponent]).includes('New note'))
  assert.deepEqual(
    calls.filter(([method]) => method !== 'members.list'),
    [
      ['notes.list', { spaceId: 'team' }],
      ['folders.list', { spaceId: 'team' }],
      ['spaces.list', {}],
      ['notes.list', { spaceId: 'team' }],
      ['folders.list', { spaceId: 'team' }],
      ['spaces.list', {}]
    ]
  )
  summaries = [{ noteId: 'all-note', folderId: 'child', name: 'Nested', updatedAt: 1 }]
  props.onRefresh()
  await flush()
  assert.equal(renderRows(list(render()))[0].props.folderName, 'Projects › child')

  list(render()).onScroll({ nativeEvent: { contentOffset: { y: 150 } } })
  summaries = [{ ...summaries[0], name: 'Updated', excerpt: 'New preview' }]
  const reopened = makeScreen()
  assert.equal(list(render(reopened)).data[0].name, 'Nested')
  assert.equal(list(render(reopened)).contentOffset.y, 150)
  reopened.effects()
  assert.equal(list(render(reopened)).refreshing, false)
  assert.equal(list(render(reopened)).data[0].name, 'Nested')
  await flush()
  assert.equal(list(render(reopened)).data[0].name, 'Updated')
  assert.equal(list(render(reopened)).data[0].excerpt, 'New preview')
}

// TalkBack can open the same note sheet without performing a hold gesture.
{
  const opened = []
  const row = component(
    '../src/components/NoteRow.tsx',
    {
      ...common,
      'react-native': {
        ...native,
        Animated: { Value: class {}, View: 'Animated.View' },
        PanResponder: { create: (panHandlers) => ({ panHandlers }) }
      },
      '@peernotes/shared/palette': { deviceColorIds: [] },
      '../format': { formatRelativeTime: () => 'Now' }
    },
    'NoteRow'
  )
  const note = { noteId: 'accessible', name: 'Plans', folderId: 'child' }
  const props = { note, theme, interactive: true, onLongPress: (item) => opened.push(item.noteId) }
  const control = (tree) => find(tree, (node) => node.type === 'TouchableOpacity')
  const action = { nativeEvent: { actionName: 'longpress' } }
  let pressable = control(row.render(props))
  assert.deepEqual(pressable.props.accessibilityActions, [{ name: 'longpress', label: 'Note actions' }])
  pressable.props.onAccessibilityAction(action)
  pressable = control(row.render({ ...props, interactive: false }))
  assert.equal(pressable.props.accessibilityActions, undefined)
  pressable.props.onAccessibilityAction(action)
  assert.deepEqual(opened, ['accessible'])
}

console.log('folders.test: ok')
