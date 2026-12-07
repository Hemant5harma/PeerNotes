// Tests for src/screenMemory.ts (fix-mobile-remount-state): App.tsx renders
// only the top route of the nav stack, so screens unmount when another is
// pushed and remount on the way back. The module keeps per-screen state alive
// for the app run: the last search query, each note's editor mode (bounded,
// oldest evicted), and a once-per-app-run mark for the editor's scrollTo jump.
import assert from 'node:assert/strict'
import { component, find, flush, nodes, text } from './component-harness.mjs'
import {
  __resetScreenMemory,
  getEditorMode,
  getEditorPosition,
  getLastSearchQuery,
  getTodayDate,
  markScrollApplied,
  resetScrollApplied,
  setEditorMode,
  setEditorPosition,
  setLastSearchQuery,
  setTodayDate
} from '../src/screenMemory.ts'

__resetScreenMemory()

// Search query round trip: set, read back, clear.
setLastSearchQuery('grocery list')
assert.equal(getLastSearchQuery(), 'grocery list')
setLastSearchQuery('')
assert.equal(getLastSearchQuery(), '')

// Editor mode is per note: two notes in the same space keep their own modes,
// an unknown note has none, and notes in other spaces are independent.
setEditorMode('s1', 'n1', 'reading')
setEditorMode('s1', 'n2', 'live')
assert.equal(getEditorMode('s1', 'n1'), 'reading')
assert.equal(getEditorMode('s1', 'n2'), 'live')
assert.equal(getEditorMode('s1', 'n3'), undefined)
assert.equal(getEditorMode('s2', 'n1'), undefined)

// The editor-mode map caps at 200: adding the 201st entry evicts the oldest
// insertion, and re-setting an existing key moves it to the newest end.
__resetScreenMemory()
for (let i = 0; i < 200; i++) setEditorMode('cap', `n${i}`, 'live')
setEditorMode('cap', 'n0', 'reading') // re-set: n0 becomes the newest
setEditorMode('cap', 'n200', 'live') // 201st entry: the oldest (n1) goes
assert.equal(getEditorMode('cap', 'n0'), 'reading')
assert.equal(getEditorMode('cap', 'n1'), undefined)
assert.equal(getEditorMode('cap', 'n2'), 'live')
assert.equal(getEditorMode('cap', 'n199'), 'live')
assert.equal(getEditorMode('cap', 'n200'), 'live')

// markScrollApplied: true the first time a scrollTo is shown, false on a
// remount with the same (space, note, line) — and other keys are independent.
__resetScreenMemory()
assert.equal(markScrollApplied('s1:n1:42'), true)
assert.equal(markScrollApplied('s1:n1:42'), false)
assert.equal(markScrollApplied('s1:n1:43'), true)
assert.equal(markScrollApplied('s1:n2:42'), true)
resetScrollApplied('s1', 'n1', 42)
assert.equal(markScrollApplied('s1:n1:42'), true, 'opening the same result again can request a fresh jump')
assert.equal(markScrollApplied('s1:n1:43'), false)

// __resetScreenMemory clears everything, like a fresh app run.
setLastSearchQuery('leftover')
const readerRoute = {}
const position = { line: 21, anchor: 95, head: 90 }
setEditorPosition(readerRoute, 's', 'n', position)
assert.equal(getEditorPosition('s', 'n', readerRoute), position)
assert.equal(getEditorPosition('s', 'n'), position, 'a new route to the same note restores its position')
assert.equal(getEditorPosition('s', 'other'), undefined, 'a different note starts without a saved position')
setEditorPosition({}, 's', 'n', { line: 30, anchor: 140, head: 140 })
assert.equal(getEditorPosition('s', 'n', readerRoute), position, 'Back restores the original route position')
setEditorMode('s', 'n', 'reading')
markScrollApplied('k')
__resetScreenMemory()
assert.equal(getLastSearchQuery(), '')
assert.equal(getEditorMode('s', 'n'), undefined)
assert.equal(getEditorPosition('s', 'n', readerRoute), undefined)
assert.equal(markScrollApplied('k'), true)

const todayRoute = { name: 'today' }
const opened = []
const calls = []
const dailyNote = { noteId: 'note', name: '2026-01-01', excerpt: 'A daily note', folderId: 'daily' }
const screen = (writable, notes) =>
  component('../src/screens/Today.tsx', {
    'react-native': {
      ActivityIndicator: 'ActivityIndicator',
      ScrollView: 'ScrollView',
      Text: 'Text',
      TouchableOpacity: 'TouchableOpacity',
      View: 'View',
      StyleSheet: { create: (style) => style },
      Alert: { alert: (...args) => assert.fail(args.join(' ')) }
    },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    'lucide-react-native': {},
    '../api': {
      call: async (method, params) => {
        calls.push([method, params])
        if (method === 'spaces.list') return [{ spaceId: 'space', name: 'My space', kind: 'personal', writable }]
        if (method === 'folders.list') return [{ folderId: 'daily', name: 'Daily', parentId: null }]
        if (method === 'notes.list') return notes
        if (method === 'daily.open') return { noteId: 'note' }
        assert.fail(`Unexpected RPC: ${method}`)
      }
    },
    '../labels': { userMessage: String },
    '../nav': {
      useNav: () => ({ current: todayRoute, push: (...args) => opened.push(args) }),
      useBackHandler() {}
    },
    '../screenMemory': { getTodayDate, setTodayDate },
    '../theme': { useTheme: () => ({ colors: {} }) }
  })

setTodayDate(todayRoute, new Date(2026, 0, 2))
const today = screen(true, [dailyNote])
today.render()
today.effects()
await flush()
find(today.render(), (node) => node.props?.accessibilityLabel === 'Previous day').props.onPress()
find(today.render(), (node) => node.props?.accessibilityLabel === 'Open daily note').props.onPress()
await flush()
assert.deepEqual(calls.at(-1), ['daily.open', { spaceId: 'space', date: '2026-01-01' }])
assert.deepEqual(opened, [['editor', { spaceId: 'space', noteId: 'note' }]])
const backToToday = screen(false, [dailyNote])
backToToday.render()
backToToday.effects()
await flush()
assert.match(text(backToToday.render()), /A daily note/)
find(backToToday.render(), (node) => node.props?.accessibilityLabel === 'Open daily note').props.onPress()
await flush()
assert.equal(opened.length, 2, 'an existing read-only note can still be opened')
find(backToToday.render(), (node) => node.props?.accessibilityLabel === 'Next day').props.onPress()
const missing = backToToday.render()
assert.match(text(missing), /No daily note in this read-only space/)
assert.doesNotMatch(text(missing), /Start writing/)
assert.ok(!nodes(missing).some((node) => /Open .*note/.test(node.props?.accessibilityLabel ?? '')))
assert.equal(getTodayDate({ name: 'today' }).toDateString(), new Date().toDateString())

console.log('screen-memory.test: ok')
