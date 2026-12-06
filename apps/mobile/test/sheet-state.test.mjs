import assert from 'node:assert/strict'
import * as sheetState from '../src/sheetState.ts'
import { component, find, nodes } from './component-harness.mjs'

const {
  DETAILS_INITIAL_TAB,
  DETAILS_PANE_WIDTH,
  NOTE_INFO_TABS,
  NOTE_INFO_TAB_LABELS,
  detailsDragSnap,
  detailsLayout,
  editorChromeLayer
} = sheetState

assert.deepEqual(NOTE_INFO_TABS, ['outline', 'links', 'history', 'info'])
assert.deepEqual(Object.values(NOTE_INFO_TAB_LABELS), ['Outline', 'Links', 'History', 'Info'])
assert.equal(DETAILS_INITIAL_TAB, 'outline')

assert.deepEqual(detailsLayout(360, 752), { pane: false, compactHeight: 400, expandedHeight: 692 })
assert.deepEqual(detailsLayout(599, 300), { pane: false, compactHeight: 276, expandedHeight: 276 })
assert.equal(detailsLayout(600, 752).pane, true)
assert.equal(DETAILS_PANE_WIDTH, 320)
assert.equal(detailsDragSnap(false, -64, 0), 'expanded')
assert.equal(detailsDragSnap(false, -20, -0.7), 'expanded')
assert.equal(detailsDragSnap(true, 64, 0), 'compact')
assert.equal(detailsDragSnap(false, 64, 0), 'closed')
assert.equal(detailsDragSnap(false, 14, 0), 'compact')
assert.equal(detailsDragSnap(true, 14, 0), 'expanded')

assert.equal(editorChromeLayer({ sheetOpen: true, menuOpen: false }), 'sheet')
assert.equal(editorChromeLayer({ sheetOpen: true, menuOpen: true }), 'sheet')
assert.equal(editorChromeLayer({ sheetOpen: false, menuOpen: true }), 'menu')
assert.equal(editorChromeLayer({ sheetOpen: false, menuOpen: false }), 'none')

function sheet(width) {
  const moves = []
  const closeEvents = []
  let onBack
  const animations = []
  class Value {
    constructor(value) {
      this.value = value
    }
    setValue(value) {
      this.value = value
    }
    stopAnimation() {}
  }
  const native = {
    AccessibilityInfo: {
      isReduceMotionEnabled: async () => false,
      addEventListener: () => ({ remove() {} })
    },
    Animated: {
      Value,
      View: 'Animated.View',
      timing: (value, options) => ({
        start: (done) => {
          value.setValue(options.toValue)
          animations.push(options.toValue)
          done?.({ finished: true })
        }
      })
    },
    PanResponder: { create: (panHandlers) => ({ panHandlers }) },
    StyleSheet: { create: (styles) => styles, absoluteFill: {}, hairlineWidth: 1 },
    TouchableOpacity: 'TouchableOpacity',
    View: 'View',
    useWindowDimensions: () => ({ width, height: 776 })
  }
  const view = component(
    '../src/components/NoteSheet.tsx',
    {
      'react-native': native,
      'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 0 }) },
      './noteinfo/NoteInfoPanel': { NoteInfoPanel: 'Details content' },
      '../nav': {
        useBackHandler: (handler) => {
          onBack = handler
        }
      },
      '../sheetState': sheetState,
      '../theme': { useTheme: () => ({ colors: {} }) }
    },
    'OpenDetails',
    true
  )
  const render = () => {
    const tree = view.render({
      spaceId: 'space',
      noteId: 'note',
      onClose: () => closeEvents.push('close'),
      onJumpToLine: (line) => moves.push(line)
    })
    view.effects()
    return tree
  }
  const details = (tree) => find(tree, (node) => node.type === 'Details content').props
  return { render, details, closeEvents, moves, animations, back: () => onBack() }
}

{
  const { render, details, animations, moves, closeEvents, back } = sheet(360)
  let tree = render()
  assert.equal(animations.at(-1), 400)
  assert.equal(details(tree).expanded, false)
  details(tree).onToggleExpand()
  tree = render()
  assert.equal(animations.at(-1), 692)
  assert.equal(details(tree).expanded, true)
  const drag = details(tree).dragHandlers
  assert.equal(drag.onMoveShouldSetPanResponderCapture(null, { dx: 5, dy: 32 }), true)
  assert.equal(drag.onMoveShouldSetPanResponderCapture(null, { dx: 32, dy: 5 }), false)
  drag.onPanResponderRelease(null, { dy: 60, vy: 0 })
  tree = render()
  assert.equal(animations.at(-1), 400)
  details(tree).dragHandlers.onPanResponderRelease(null, { dy: -60, vy: 0 })
  tree = render()
  assert.equal(animations.at(-1), 692)
  details(tree).onJumpToLine(7)
  assert.deepEqual(moves, [7])
  assert.deepEqual(closeEvents, ['close'])
  assert.equal(back(), true)
  assert.deepEqual(closeEvents, ['close'])
}

{
  const { render, details, closeEvents } = sheet(360)
  details(render()).dragHandlers.onPanResponderRelease(null, { dy: 64, vy: 0 })
  assert.deepEqual(closeEvents, ['close'])
}

// A long-press sheet can be dismissed from its backdrop, Android Back, or VoiceOver escape.
{
  let hardwareBack
  let selectionDismissed = 0
  const router = component(
    '../src/nav.tsx',
    {
      'react-native': {
        BackHandler: {
          addEventListener: (_, handler) => {
            hardwareBack = handler
            return { remove() {} }
          }
        }
      },
      './updates': { useUpdaterLifecycle() {} }
    },
    'NavProvider'
  )
  const { registerBackHandler } = router.render({ initial: 'folderNotes' }).props.value
  router.effects()
  let unregister
  let closed = 0
  const mocks = {
    'react-native': {
      Pressable: 'Pressable',
      ScrollView: 'ScrollView',
      Text: 'Text',
      View: 'View',
      StyleSheet: { create: (styles) => styles, absoluteFill: {} }
    },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 24 }) },
    'lucide-react-native': {},
    '../api': {},
    '../confirm': {},
    '../folderTree': {},
    '../labels': {},
    '../nav': { useBackHandler: (handler, layer) => (unregister = registerBackHandler(handler, layer)) },
    '../noteActions': {},
    '../theme': { useTheme: () => ({ colors: {}, elevation: {} }) },
    './NoteSheet': { NoteSheet: 'NoteSheet' }
  }
  const panel = component('../src/components/NoteActionsSheet.tsx', mocks, 'ActionPanel')
  const tree = panel.render({ title: 'A note', closeLabel: 'Close note actions', onClose: () => closed++ })
  find(tree, (node) => node.props.accessibilityLabel === 'Close note actions').props.onPress()
  registerBackHandler(() => {
    selectionDismissed++
    return true
  })
  assert.equal(hardwareBack(), true)
  assert.equal(selectionDismissed, 0, 'a screen handler updated after the sheet opened runs after the sheet')
  unregister()
  assert.equal(hardwareBack(), true)
  assert.equal(selectionDismissed, 1)
  tree.props.onAccessibilityEscape()
  assert.equal(closed, 3)

  let wentBack = false
  panel.render({
    title: 'Choose a folder',
    closeLabel: 'Close folder picker',
    onClose: () => closed++,
    onBack: () => {
      wentBack = true
    }
  })
  assert.equal(hardwareBack(), true)
  assert.equal(wentBack, true)
  assert.equal(closed, 3)

  const actions = component('../src/components/NoteActionsSheet.tsx', mocks, 'NoteActionsSheet')
  const open = actions.render({ spaceId: 'space', note: { noteId: 'note', name: 'A note' } })
  const menu = find(open, (node) => node.type.name === 'OpenNoteActions')
  menu.props.onDetails()
  const details = find(actions.render({ spaceId: 'space', note: null }), (node) => node.type === 'NoteSheet')
  assert.equal(details.props.noteId, 'note', 'List Details stays open when the context sheet closes')
}

{
  const { render, details, moves, closeEvents, back } = sheet(600)
  const tree = render()
  const panel = find(tree, (node) => node.type === 'Animated.View')
  assert.ok(panel.props.style.flat().some((style) => style?.width === DETAILS_PANE_WIDTH))
  assert.equal(details(tree).pane, true)
  assert.equal(details(tree).onToggleExpand, undefined)
  details(tree).onJumpToLine(7)
  assert.deepEqual(moves, [7])
  assert.deepEqual(closeEvents, [])
  assert.equal(back(), true)
  assert.deepEqual(closeEvents, ['close'])
}

{
  const values = {
    'appearance.mobileTextSize': 17,
    'appearance.lineSpacing': 1.6,
    'appearance.margins': 16,
    'appearance.writingFont': 'serif',
    'editor.typewriterScrolling': false,
    'editor.focusMode': false
  }
  const settingsSchema = Object.fromEntries(Object.keys(values).map((key) => [key, { label: key }]))
  Object.assign(settingsSchema['appearance.writingFont'], { options: ['serif'], optionLabels: { serif: 'Serif' } })
  const typography = component(
    '../src/components/TypographySheet.tsx',
    {
      'react-native': {
        AccessibilityInfo: {},
        Animated: { Value: class {}, View: 'Animated.View' },
        Modal: 'Modal',
        PanResponder: { create: () => ({ panHandlers: {} }) },
        Pressable: 'Pressable',
        ScrollView: 'ScrollView',
        StyleSheet: { create: (styles) => styles },
        Text: 'Text',
        View: 'View'
      },
      'lucide-react-native': {},
      '@peernotes/shared/settings': { settingsSchema },
      '../settings': {
        useSetting: (key) => [values[key]],
        stepTypographyNumber: (_, value, direction) => value + direction
      },
      '../theme': { useTheme: () => ({ colors: {} }) }
    },
    'TypographySheet'
  )
  const views = []
  const tree = typography.render({ open: true, view: 'live', onClose() {}, onViewChange: (view) => views.push(view) })
  const group = find(tree, (node) => node.props.accessibilityLabel === 'View')
  assert.equal(group.props.accessibilityRole, 'radiogroup')
  const options = nodes(group).filter((node) => node.props.accessibilityRole === 'radio')
  assert.deepEqual(
    options.map(({ props }) => [props.accessibilityLabel, props.accessibilityState.checked]),
    [
      ['Live', true],
      ['Source', false],
      ['Reading', false]
    ]
  )
  options[1].props.onPress()
  assert.deepEqual(views, ['source'])
}

console.log('sheet-state test OK')

// Include update regressions in the existing mobile/root runner without a script change.
await import('./updates.test.mjs')
