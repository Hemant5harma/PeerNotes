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
      '../nav': { useNav: () => ({ push: (...args) => calls.push(args) }) },
      '../folderTree': folderTree,
      '../api': { call: callBackend },
      '../account': { useAccountStatus: () => callBackend('account.status') },
      '../confirm': { confirmLeaveSpace() {} },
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
    onLeaveSpace() {},
    onDeleteSpace() {}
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
  inactive.props.onLongPress()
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
    ['All notes', [['close'], ['folderNotes', { spaceId: 'family', spaceName: 'Family' }]]],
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

console.log('library.test: ok')
