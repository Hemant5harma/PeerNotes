import assert from 'node:assert/strict'
import { compile, component, find, flush, nodes, read, text } from './component-harness.mjs'

const folderTree = {}
new Function('exports', compile(read('../src/folderTree.ts')))(folderTree)

const folder = (folderId, name, parentId = null, deleted = false) => ({ folderId, name, parentId, deleted })
const folders = [
  folder('books', 'Books'),
  folder('porto', 'Porto', 'portugal'),
  folder('hotel', 'Hotel', 'porto'),
  folder('portugal', 'Portugal', 'travel'),
  folder('travel', 'Travel'),
  folder('deleted', 'Deleted', 'books', true),
  folder('orphan', 'Orphan', 'deleted')
]

const colors = Object.fromEntries(
  ['paper2', 'text', 'textMuted', 'border', 'borderStrong', 'accent', 'selected', 'scrim'].map((key) => [key, key])
)
const personal = { spaceId: 'personal', name: 'Personal', kind: 'personal', writable: true, role: null }
const family = { spaceId: 'family', name: 'Family', kind: 'shared', writable: true, role: 'editor' }

function setup({ reduceMotion = true, width = 360 } = {}) {
  const calls = []
  const transitions = []
  let motionChanged
  class Value {
    constructor(value) {
      this.value = value
    }
    setValue(value) {
      this.value = value
    }
    interpolate(input) {
      return input
    }
  }
  const backendCalls = []
  const callBackend = (method) => {
    backendCalls.push(method)
    throw new Error('Library should only use data passed by Home')
  }
  const screen = component(
    '../src/components/Drawer.tsx',
    {
      'react-native': {
        Animated: {
          View: 'Animated.View',
          Value,
          timing(value, config) {
            const transition = {
              config,
              finish: (finished = true) => {
                if (finished) value.setValue(config.toValue)
                transition.callback({ finished })
              },
              start: (callback) => {
                transition.callback = callback
                transitions.push(transition)
              },
              stop: () => transition.finish(false)
            }
            return transition
          }
        },
        AccessibilityInfo: {
          isReduceMotionEnabled: async () => reduceMotion,
          addEventListener: (event, handler) => {
            assert.equal(event, 'reduceMotionChanged')
            motionChanged = handler
            return { remove() {} }
          }
        },
        Alert: { alert: (...args) => calls.push(['alert', ...args]) },
        Modal: 'Modal',
        Pressable: 'Pressable',
        ScrollView: 'ScrollView',
        StyleSheet: { create: (styles) => styles, absoluteFill: {} },
        Text: 'Text',
        View: 'View',
        useWindowDimensions: () => ({ width })
      },
      'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 24, bottom: 24 }) },
      'lucide-react-native': new Proxy({}, { get: (_, name) => name }),
      '../theme': { useTheme: () => ({ colors }) },
      '../nav': {
        useNav: () => ({
          push: (...args) => calls.push(args),
          reset: (...args) => calls.push(['reset', ...args])
        })
      },
      '../folderTree': folderTree,
      '../api': { call: callBackend },
      '../account': { useAccountStatus: () => callBackend('account.status') },
      '../confirm': { confirmLeaveSpace: (name, onConfirm) => calls.push(['confirm leave', name, onConfirm]) },
      './DeleteSpaceModal': { DeleteSpaceModal: 'DeleteSpaceModal' }
    },
    'Drawer'
  )

  const props = {
    open: true,
    spaces: [personal, family],
    currentSpaceId: family.spaceId,
    account: null,
    folders,
    onClose: () => calls.push(['close']),
    onSelectSpace: (id) => calls.push(['select', id]),
    onOpenFolder: (id, name) => calls.push(['folder', id, name]),
    onLeaveSpace: (space) => calls.push(['leave', space.spaceId]),
    onDeleteSpace: (space) => calls.push(['delete', space.spaceId])
  }
  const render = (overrides) => {
    Object.assign(props, overrides)
    return screen.render(props)
  }
  async function mount(overrides) {
    render(overrides)
    screen.effects()
    await flush()
    render()
    screen.effects()
    return render()
  }
  return {
    render,
    mount,
    calls,
    backendCalls,
    transitions,
    effects: screen.effects,
    setMotion: (v) => motionChanged(v)
  }
}

const has = (tree, label) => nodes(tree).some((node) => node.props?.accessibilityLabel === label)
const button = (tree, label) =>
  find(tree, (node) => node.props?.accessibilityRole === 'button' && node.props?.accessibilityLabel === label)
const style = (node) => Object.assign({}, ...[node.props.style].flat().filter(Boolean))
const folderIndent = (tree, label) =>
  style(find(tree, (node) => node.type === 'View' && node.props.children.includes(button(tree, label)))).paddingLeft
const panel = (tree) => find(tree, (node) => node.type === 'Animated.View' && style(node).width)
const overlay = (tree) => find(tree, (node) => node.props?.pointerEvents)

{
  const library = setup()
  const owned = { ...family, person: 'owner' }
  const tree = await library.mount({ spaces: [owned], account: { personId: 'owner' } })
  const row = button(tree, 'Family, Editor').props
  assert.match(row.accessibilityHint, /manage space/)
  const manage = row.accessibilityActions.find(({ label }) => label === 'Manage space')
  assert.ok(manage)
  row.onAccessibilityAction({ nativeEvent: { actionName: 'activate' } })
  assert.deepEqual(library.calls, [])
  row.onAccessibilityAction({ nativeEvent: { actionName: manage.name } })
  const ownerActions = library.calls.pop()[3]
  assert.deepEqual(
    ownerActions.map(({ text }) => text),
    ['Share & members', 'Delete space', 'Cancel']
  )
  ownerActions[1].onPress()
  const confirmation = find(library.render(), (n) => n.type === 'DeleteSpaceModal')
  assert.equal(confirmation.props.spaceName, 'Family')
  assert.deepEqual(library.calls, [])
  confirmation.props.onConfirm()
  assert.deepEqual(library.calls.splice(0), [['delete', 'family']])

  button(library.render({ account: { personId: 'member' } }), 'Family, Editor').props.onLongPress()
  const memberActions = library.calls.pop()[3]
  assert.deepEqual(
    memberActions.map(({ text }) => text),
    ['Share & members', 'Leave space', 'Cancel']
  )
  memberActions[1].onPress()
  const [action, spaceName, accept] = library.calls.pop()
  assert.deepEqual([action, spaceName], ['confirm leave', 'Family'])
  accept()
  assert.deepEqual(library.calls.splice(0), [['leave', 'family']])
  memberActions[0].onPress()
  assert.deepEqual(library.calls, [['close'], ['members', { spaceId: 'family', spaceName: 'Family' }]])
}

{
  const library = setup()
  let tree = await library.mount()
  assert.equal(style(panel(tree)).width, 306)
  assert.equal(style(overlay(tree)).bottom, 24)
  assert.equal(style(panel(tree)).transform[0].translateX, 0)
  assert.deepEqual(library.transitions, [], 'reduce motion opens immediately')

  const active = button(tree, 'Family, Editor')
  const inactive = button(tree, 'Personal, Only you')
  assert.equal(active.props.accessibilityState.selected, true)
  assert.equal(style(active).backgroundColor, colors.selected)
  assert.equal(style(active).borderLeftColor, colors.accent)
  assert.equal(style(active).borderLeftWidth, 3)
  assert.ok(nodes(active).some((node) => node.type === 'Check'))
  assert.equal(inactive.props.accessibilityState.selected, false)
  assert.equal(inactive.props.accessibilityActions, undefined)
  assert.equal(inactive.props.accessibilityHint, undefined)
  assert.equal(inactive.props.onLongPress, undefined)
  assert.deepEqual(library.calls, [], 'Personal has no long-press actions')

  assert.equal(folderIndent(tree, 'Books'), 0)
  assert.equal(folderIndent(tree, 'Travel'), 0)
  assert.equal(has(tree, 'Portugal'), false)
  assert.equal(has(tree, 'Expand Books'), false, 'deleted children do not get disclosures')
  const disclosure = button(tree, 'Expand Travel')
  assert.equal(disclosure.props.accessibilityState.expanded, false)
  assert.equal(style(disclosure).width, 48)
  assert.equal(style(disclosure).minHeight, 48)
  disclosure.props.onPress()
  tree = library.render()
  assert.equal(button(tree, 'Collapse Travel').props.accessibilityState.expanded, true)
  assert.equal(folderIndent(tree, 'Portugal'), 16)
  button(tree, 'Expand Portugal').props.onPress()
  tree = library.render()
  assert.equal(folderIndent(tree, 'Porto'), 32)
  assert.equal(has(tree, 'Hotel'), false)
  const drill = button(tree, 'Browse Porto')
  assert.equal(drill.props.accessibilityState.expanded, false)
  drill.props.onPress()
  tree = library.render()
  assert.equal(folderIndent(tree, 'Hotel'), 0)
  assert.equal(has(tree, 'Books'), false)
  assert.match(text(button(tree, 'Back to Portugal')), /Travel › Portugal › Porto/)
  button(tree, 'Back to Portugal').props.onPress()
  tree = library.render()
  assert.equal(folderIndent(tree, 'Porto'), 0)
  button(tree, 'Back to Travel').props.onPress()
  button(library.render(), 'Back to folders').props.onPress()
  tree = library.render()
  assert.equal(folderIndent(tree, 'Porto'), 32)
  button(tree, 'Collapse Travel').props.onPress()
  tree = library.render()
  assert.equal(has(tree, 'Portugal'), false)
  assert.equal(has(tree, 'Porto'), false)
  assert.deepEqual(library.calls, [], 'disclosing and drilling only change the tree')
  button(tree, 'Expand Travel').props.onPress()
  assert.equal(has(library.render(), 'Porto'), true, 'a collapsed parent retains its child expansion')

  button(library.render(), 'Portugal').props.onPress()
  assert.deepEqual(library.calls, [['folder', 'portugal', 'Portugal'], ['close']])
  assert.deepEqual(library.backendCalls, [])
  assert.equal(library.render({ open: false }), null)
  library.effects()
  assert.equal(has(library.render({ open: true }), 'Collapse Travel'), true, 'reopening keeps the expanded folders')
  assert.equal(has(library.render({ currentSpaceId: 'personal' }), 'Expand Travel'), true, 'expansion is space-scoped')
}

{
  const library = setup({ width: 412 })
  let tree = await library.mount()
  assert.equal(style(panel(tree)).width, 320)
  for (const [label, expected] of [
    ['Personal, Only you', [['select', 'personal'], ['close']]],
    ['All notes', [['select', 'family'], ['close'], ['reset', 'home']]],
    ['New folder', [['close'], ['createFolder', { spaceId: 'family' }]]],
    ['New space', [['close'], ['createSpace']]],
    ['Join a space', [['close'], ['joinSpace']]],
    ['Profile', [['close'], ['profile']]],
    ['Settings', [['close'], ['settings']]],
    ['Dismiss Library', [['close']]],
    ['Close Library', [['close']]]
  ]) {
    library.calls.length = 0
    button(tree, label).props.onPress()
    assert.deepEqual(library.calls, expected, label)
  }
  library.calls.length = 0
  tree.props.onRequestClose()
  assert.deepEqual(library.calls, [['close']], 'Android Back closes the Library')

  for (const readOnly of [
    { ...family, writable: false },
    { ...family, role: 'viewer' }
  ]) {
    tree = library.render({ spaces: [readOnly], folders: [] })
    assert.equal(has(tree, 'New folder'), false)
    assert.equal(has(tree, 'All notes'), true)
    assert.match(text(tree), /No folders in this space\./)
  }
}

{
  const library = setup({ reduceMotion: false })
  assert.equal(await library.mount({ open: false }), null)
  assert.deepEqual(library.backendCalls, [])
  assert.deepEqual(library.transitions, [])
  library.render({ open: true })
  library.effects()
  let tree = library.render()
  const opening = library.transitions.at(-1)
  assert.deepEqual(opening.config, { toValue: 1, duration: 160, useNativeDriver: true })
  assert.deepEqual(style(panel(tree)).transform[0].translateX.outputRange, [-306, 0])
  opening.finish()
  library.render({ open: false })
  library.effects()
  tree = library.render()
  assert.equal(overlay(tree).props.pointerEvents, 'none')
  assert.equal(overlay(tree).props.importantForAccessibility, 'no-hide-descendants')
  const closing = library.transitions.at(-1)
  assert.deepEqual(closing.config, { toValue: 0, duration: 160, useNativeDriver: true })
  closing.finish()
  assert.equal(library.render(), null)

  library.setMotion(true)
  library.render({ open: true })
  library.effects()
  assert.equal(style(panel(library.render())).transform[0].translateX, 0)
  assert.equal(library.render({ open: false }), null, 'reduce motion closes immediately')
  assert.equal(library.transitions.length, 2)
  assert.deepEqual(library.backendCalls, [], 'opening and closing never fetch Library data')
}

{
  const calls = []
  const switcher = component(
    '../src/components/SpaceSwitcher.tsx',
    {
      'react-native': {
        Animated: { View: 'Animated.View' },
        Modal: 'Modal',
        Pressable: 'Pressable',
        ScrollView: 'ScrollView',
        StyleSheet: { create: (styles) => styles, absoluteFill: {} },
        Text: 'Text',
        View: 'View'
      },
      'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 24, left: 0 }) },
      'lucide-react-native': new Proxy({}, { get: (_, name) => name }),
      '../nav': { useNav: () => ({}) },
      '../theme': { useTheme: () => ({ colors, elevation: { overlay: {} } }) },
      './Drawer': {
        spaceSubtitle: (space) => (space.kind === 'personal' ? 'Only you' : 'Editor'),
        useOverlayTransition: () => ({ visible: true, progress: 1, reduceMotion: true })
      }
    },
    'SpaceSwitcher'
  )
  const tree = switcher.render({
    open: true,
    headerHeight: 56,
    spaces: [personal, family],
    currentSpaceId: personal.spaceId,
    onClose: () => calls.push(['close']),
    onSelectSpace: (id) => calls.push(['select', id]),
    onLongPressSpace: (space) => calls.push(['manage', space.spaceId])
  })
  const sharedRow = find(tree, (n) => n.props.accessibilityLabel === 'Family, Editor').props
  const personalRow = find(tree, (n) => n.props.accessibilityLabel === 'Personal, Only you').props
  assert.match(sharedRow.accessibilityHint, /manage space/)
  assert.equal(personalRow.accessibilityHint, undefined)
  assert.equal(personalRow.accessibilityActions, undefined)
  const manage = sharedRow.accessibilityActions.find(({ label }) => label === 'Manage space')
  assert.ok(manage)
  sharedRow.onAccessibilityAction({ nativeEvent: { actionName: 'activate' } })
  assert.deepEqual(calls, [])
  sharedRow.onAccessibilityAction({ nativeEvent: { actionName: manage.name } })
  sharedRow.onLongPress()
  sharedRow.onPress()
  assert.deepEqual(calls, [['manage', 'family'], ['manage', 'family'], ['select', 'family'], ['close']])
}

{
  const calls = []
  const pushes = []
  const alerts = []
  let space = family
  let currentFolders = folders
  const nav = {
    current: { params: { spaceId: 'family', spaceName: 'Family' } },
    push: (...args) => pushes.push(args)
  }
  const screen = component('../src/screens/Folders.tsx', {
    'react-native': {
      Alert: { alert: (...args) => alerts.push(args) },
      FlatList: 'FlatList',
      Modal: 'Modal',
      StyleSheet: { create: (styles) => styles },
      Text: 'Text',
      TouchableOpacity: 'TouchableOpacity',
      View: 'View'
    },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    'lucide-react-native': new Proxy({}, { get: (_, name) => name }),
    '../api': {
      call: async (method, params) => {
        if (method === 'spaces.list') return [space]
        if (method === 'folders.list') return currentFolders
        calls.push([method, params])
        if (method === 'folders.delete') currentFolders = folders.filter((f) => f.folderId !== params.folderId)
        if (method === 'folders.restore') currentFolders = folders
      }
    },
    '../folderTree': folderTree,
    '../hooks/useLiveRefresh': { useLiveRefresh() {} },
    '../labels': { userMessage: (error) => error.message },
    '../nav': { useNav: () => nav },
    '../theme': { useTheme: () => ({ colors }) }
  })
  const mainList = (tree) => find(tree, (n) => n.type === 'FlatList').props
  const renderFolder = (listProps, id) => {
    const row = listProps.renderItem({ item: listProps.data.find(({ folder }) => folder.folderId === id) })
    return row.type(row.props)
  }
  assert.equal(has(screen.render(), 'New folder'), false)
  screen.effects()
  await flush()
  let tree = screen.render()
  const create = button(tree, 'New folder')
  assert.match(text(create), /New folder/)
  assert.equal(style(create).minHeight, 48)
  assert.equal(style(create).minWidth, 48)
  create.props.onPress()
  assert.deepEqual(pushes.pop(), ['createFolder', { spaceId: 'family' }])

  const listProps = mainList(tree)
  for (const { folder } of listProps.data) {
    const row = renderFolder(listProps, folder.folderId)
    const manage = button(row, `Folder actions for ${folder.name}`)
    assert.ok(find(manage, (n) => n.type === 'EllipsisVertical'))
    assert.equal(style(manage).minHeight, 48)
    assert.equal(style(manage).minWidth, 48)
    manage.props.onPress()
    assert.equal(alerts.at(-1)[0], folder.name)
  }
  const books = renderFolder(listProps, 'books')
  const open = button(books, 'Books')
  open.props.onPress()
  assert.deepEqual(pushes.pop(), [
    'folderNotes',
    { spaceId: 'family', spaceName: 'Family', folderId: 'books', folderName: 'Books' }
  ])
  const menu = button(books, 'Folder actions for Books')
  menu.props.onPress()
  const actions = alerts.pop()[2]
  assert.deepEqual(
    actions.map(({ text }) => text),
    ['Rename', 'Move', 'Delete']
  )
  open.props.onLongPress()
  assert.deepEqual(
    alerts.pop()[2].map(({ text }) => text),
    ['Rename', 'Move', 'Delete']
  )
  actions[0].onPress()
  assert.deepEqual(pushes.pop(), ['createFolder', { spaceId: 'family', folderId: 'books', name: 'Books' }])
  actions[1].onPress()
  const picker = find(screen.render(), (n) => n.type === 'Modal')
  const destinations = mainList(picker)
  const travel = renderFolder(destinations, 'travel')
  assert.equal(has(travel, 'Folder actions for Travel'), false)
  button(travel, 'Travel').props.onPress()
  button(screen.render(), 'Move here').props.onPress()
  await flush()
  assert.deepEqual(calls.pop(), ['folders.update', { spaceId: 'family', folderId: 'books', parentId: 'travel' }])

  actions[2].onPress()
  let confirmation = alerts.pop()
  assert.equal(confirmation[0], 'Delete folder')
  confirmation[2][0].onPress?.()
  assert.deepEqual(calls, [])
  actions[2].onPress()
  confirmation = alerts.pop()
  confirmation[2][1].onPress()
  await flush()
  assert.deepEqual(calls.pop(), ['folders.delete', { spaceId: 'family', folderId: 'books' }])
  tree = screen.render()
  assert.ok(!mainList(tree).data.some(({ folder }) => folder.folderId === 'books'))
  button(tree, 'Undo').props.onPress()
  await flush()
  assert.deepEqual(calls.pop(), ['folders.restore', { spaceId: 'family', folderId: 'books' }])
  assert.ok(mainList(screen.render()).data.some(({ folder }) => folder.folderId === 'books'))

  for (const readOnly of [
    { ...family, role: 'viewer' },
    { ...family, writable: false }
  ]) {
    space = readOnly
    await mainList(screen.render()).onRefresh()
    tree = screen.render()
    assert.equal(has(tree, 'New folder'), false)
    const row = renderFolder(mainList(tree), 'books')
    assert.equal(has(row, 'Folder actions for Books'), false)
    assert.equal(button(row, 'Books').props.onLongPress, undefined)
  }
}

{
  const daily = Promise.withResolvers()
  const calls = []
  const routes = []
  const route = { name: 'today' }
  const screen = component('../src/screens/Today.tsx', {
    'react-native': {
      StyleSheet: { create: (styles) => styles },
      Alert: { alert: (...args) => assert.fail(args.join(' ')) }
    },
    'react-native-safe-area-context': {},
    'lucide-react-native': {},
    '../api': {
      call: async (method, params) => {
        calls.push([method, params])
        if (method === 'spaces.list') return [{ spaceId: 'personal', kind: 'personal', writable: true }]
        if (method === 'folders.list') return []
        if (method === 'daily.open') return daily.promise
        assert.fail(method)
      }
    },
    '../labels': { userMessage: String },
    '../nav': { useNav: () => ({ current: route, push: (...args) => routes.push(args) }), useBackHandler() {} },
    '../screenMemory': { getTodayDate: () => new Date(2025, 0, 1) },
    '../theme': { useTheme: () => ({ colors }) }
  })
  screen.render()
  const cleanups = screen.effects()
  await flush()
  find(screen.render(), (node) => node.props?.accessibilityLabel === 'Open daily note').props.onPress()
  assert.deepEqual(calls.at(-1), ['daily.open', { spaceId: 'personal', date: '2025-01-01' }])
  for (const cleanup of cleanups) cleanup()
  daily.resolve({ noteId: 'daily-note' })
  await flush()
  assert.deepEqual(routes, [], 'leaving Today while the RPC is pending prevents the editor push')
}

console.log('library.test: ok')
