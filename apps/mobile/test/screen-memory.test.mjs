// Tests for src/screenMemory.ts (fix-mobile-remount-state): App.tsx renders
// only the top route of the nav stack, so screens unmount when another is
// pushed and remount on the way back. The module keeps per-screen state alive
// for the app run: the last search query, each note's editor mode (bounded,
// oldest evicted), and a once-per-app-run mark for the editor's scrollTo jump.
import assert from 'node:assert/strict'
import { component, compile, find, flush, nodes, read, text } from './component-harness.mjs'
import * as memory from '../src/screenMemory.ts'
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

{
  const space = { spaceId: 'travel' }
  const note = { noteId: 'lisbon', name: 'Trip to Lisbon' }
  const rows = { notes: [note], folders: [{ folderId: 'portugal' }] }
  await memory.refreshListSpaces(async () => [space])
  memory.rememberNoteList('travel', undefined, rows)
  memory.rememberNoteList('travel', 'portugal', rows)
  memory.rememberWriterRoster('travel', {
    persons: [{ personId: 'mira', displayName: 'Mira' }],
    devices: [{ writer: 'phone', person: 'mira' }]
  })
  memory.rememberListScroll('travel', 'portugal', 740)
  assert.equal(memory.getListScroll('travel', undefined), 0)
  assert.equal(memory.getListScroll('travel', 'portugal'), 740)
  assert.equal(memory.getWriterNames('travel').get('phone'), 'Mira')

  const scrollModule = {}
  new Function('require', 'exports', compile(read('../src/listScroll.ts')))(() => memory, scrollModule)
  const jumps = []
  const scroll = scrollModule.listScroll('travel', 'portugal', (jump) => jumps.push(jump))
  assert.deepEqual(scroll.contentOffset, { x: 0, y: 740 })
  scroll.onLayout({ nativeEvent: { layout: { height: 400 } } })
  scroll.onContentSizeChange(360, 550)
  scroll.onScroll({ nativeEvent: { contentOffset: { y: 150 } } })
  assert.equal(memory.getListScroll('travel', 'portugal'), 740, 'partial Android layout keeps the saved offset')
  scroll.onContentSizeChange(360, 1600)
  assert.deepEqual(jumps, [
    { offset: 150, animated: false },
    { offset: 740, animated: false }
  ])
  scroll.onScroll({ nativeEvent: { contentOffset: { y: 740 } } })
  scroll.scrollToTop()
  assert.deepEqual(jumps.at(-1), { offset: 0, animated: true })
  assert.equal(memory.getListScroll('travel', 'portugal'), 0)

  let finishOldCatalogue
  const oldCatalogue = memory.refreshListSpaces(() => new Promise((resolve) => (finishOldCatalogue = resolve)))
  await memory.refreshListSpaces(async () => [])
  finishOldCatalogue([space])
  await oldCatalogue
  assert.deepEqual(memory.getListSpaces(), [])
  assert.equal(memory.getNoteList('travel'), undefined)
  assert.equal(memory.getNoteList('travel', 'portugal'), undefined)
  assert.equal(memory.getWriterNames('travel'), undefined)

  await memory.refreshListSpaces(async () => [space])
  memory.rememberNoteList('travel', undefined, rows)
  await memory.refreshListSpaces(async () => [{ ...space, access: 'none' }])
  memory.rememberNoteList('travel', undefined, rows)
  assert.equal(memory.getNoteList('travel'), undefined, 'a late response cannot bring back revoked content')

  const spaces = Array.from({ length: 6 }, (_, i) => ({ spaceId: 'cached-' + i }))
  await memory.refreshListSpaces(async () => spaces)
  for (const { spaceId } of spaces) memory.rememberNoteList(spaceId, undefined, rows)
  assert.equal(memory.getNoteList(spaces[0].spaceId), undefined)
  assert.equal(memory.getNoteList(spaces[5].spaceId), rows)
  let finishAfterErase
  const afterErase = memory.refreshListSpaces(() => new Promise((resolve) => (finishAfterErase = resolve)))
  memory.clearScreenMemory()
  finishAfterErase(spaces)
  await afterErase
  assert.equal(memory.getListSpaces(), null)
  assert.equal(memory.getNoteList(spaces[5].spaceId), undefined)
}

{
  const undo = {}
  const writes = []
  const alerts = []
  const timers = []
  let folderExists = true
  let restoreAllowed = true
  let deleted = true
  const imports = {
    'react-native': { Alert: { alert: (...args) => alerts.push(args) } },
    './api': {
      call: async (method, params) => {
        if (method === 'folders.list') return folderExists ? [{ folderId: 'f' }] : []
        if (method === 'notes.list') return [{ noteId: 'latest', deleted }]
        if (method === 'notes.restore') {
          writes.push([method, params])
          if (restoreAllowed) deleted = false
          return {}
        }
        if (method === 'notes.delete') return {}
        assert.fail('Unexpected method ' + method)
      }
    },
    './keptPlace': { loadKeptPlace: async () => {}, clearKeptPlace() {} },
    './labels': { userMessage: String },
    './settings': { getSetting: () => false }
  }
  new Function('require', 'exports', 'setTimeout', 'clearTimeout', compile(read('../src/confirm.ts')))(
    (id) => imports[id],
    undo,
    (expire, delay) => timers.push({ expire, delay }),
    () => {}
  )
  let entry
  undo.subscribeNoteUndo((next) => (entry = next))
  const offer = undo.noteUndoForSpace('s')
  offer([{ noteId: 'old', name: 'Old' }])
  const old = entry
  offer([{ noteId: 'latest', name: 'New', folderId: 'f' }])
  assert.equal(timers[1].delay, 10_000)
  assert.equal(entry.notes[0].name, 'New')
  timers[0].expire()
  await undo.undoNoteDelete(old)
  assert.deepEqual(writes, [])
  await undo.undoNoteDelete(entry)
  assert.deepEqual(writes, [['notes.restore', { spaceId: 's', noteId: 'latest' }]])
  assert.equal(entry, null)

  offer([{ noteId: 'latest' }])
  timers.at(-1).expire()
  assert.equal(entry, null)
  offer([{ noteId: 'latest' }])
  entry.expiresAt = Date.now() - 1
  await undo.undoNoteDelete(entry)
  assert.equal(writes.length, 1, 'a delayed timer cannot permit an expired Undo')

  folderExists = false
  offer([{ noteId: 'latest', folderId: 'f' }])
  await undo.undoNoteDelete(entry)
  assert.equal(writes.length, 1)
  assert.deepEqual(alerts.pop(), ['Couldn’t restore the note', 'The original folder is gone.'])
  restoreAllowed = false
  deleted = true
  offer([{ noteId: 'latest' }])
  await undo.undoNoteDelete(entry)
  assert.equal(alerts.pop()[0], 'Couldn’t restore the note')

  const priorSession = undo.noteUndoForSpace('s')
  undo.clearNoteUndo()
  priorSession([{ noteId: 'latest' }])
  assert.equal(entry, null)

  let left = false
  undo.requestNoteDelete({
    spaceId: 's',
    note: { noteId: 'latest', name: 'From the note' },
    beforeDelete: async () => true,
    onDeleted: () => {
      assert.equal(entry.notes[0].name, 'From the note')
      left = true
    }
  })
  assert.equal(entry, null, 'the editor still confirms even with the setting toggled off')
  alerts
    .pop()[2]
    .find((button) => button.text === 'Delete')
    .onPress()
  await flush()
  assert.equal(left, true)
}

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
