import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadNotePosition, saveNotePosition } from '../src/note-position.ts'
import {
  TABS_STORAGE_KEY,
  loadTabs,
  emptySpaceTabs,
  openNote,
  openPreview,
  openNewTab,
  pinTab,
  activateTab,
  closeTab,
  closeOthers,
  closeToTheRight,
  reorderTabs,
  cycleNext,
  cyclePrevious,
  jumpTab,
  pruneMissing,
  pairFor,
  tabItems,
  joinTabs,
  changePair,
  resizePair,
  visiblePanes,
  migrateSplit
} from '../src/shell/tabs.ts'

const space = 'space-1'
const noteA = 'note-a'
const noteB = 'note-b'
const noteC = 'note-c'

assert.equal(typeof TABS_STORAGE_KEY, 'string')

test('desktop remembers each note position when switching tabs and restarting', async () => {
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const stored = new Map()
  const setStorage = (storage) =>
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  const positionA = { line: 20, anchor: 104, head: 99 }
  const positionB = { line: 8, anchor: 65, head: 65 }
  try {
    setStorage({
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => stored.set(key, value)
    })
    saveNotePosition(space, noteA, positionA)
    saveNotePosition(space, noteB, positionB)
    assert.deepEqual(loadNotePosition(space, noteA), positionA)
    assert.deepEqual(loadNotePosition(space, noteB), positionB)
    assert.equal(loadNotePosition('other-space', noteA), undefined)
    assert.equal(loadNotePosition(space, noteC), undefined)

    const restarted = await import('../src/note-position.ts?restarted')
    assert.deepEqual(restarted.loadNotePosition(space, noteB), positionB)
    assert.deepEqual(restarted.loadNotePosition(space, noteA), positionA)

    setStorage(undefined)
    saveNotePosition(space, noteC, positionB)
    assert.deepEqual(loadNotePosition(space, noteC), positionB)
  } finally {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
    else delete globalThis.localStorage
  }
})

// loadTabs parses valid JSON and ignores invalid ids; preview never restores
{
  const snapshot = loadTabs(
    JSON.stringify({
      'space-1': { ids: ['x', 123, 'y'], active: 'z', preview: 'x' }
    })
  )
  assert.deepEqual(snapshot['space-1'].ids, ['x', 'y'])
  assert.equal(snapshot['space-1'].active, 'y')
  assert.equal(snapshot['space-1'].preview, null)
}

// loadTabs drops ids that no longer exist when a set is supplied
{
  const snapshot = loadTabs(
    JSON.stringify({
      'space-1': { ids: ['a', 'b'], active: 'a' }
    }),
    new Set(['b'])
  )
  assert.deepEqual(snapshot['space-1'].ids, ['b'])
  assert.equal(snapshot['space-1'].active, 'b')
}

// loadTabs survives malformed JSON
{
  assert.deepEqual(loadTabs('not json'), {})
}

// empty space
{
  const s = emptySpaceTabs()
  assert.deepEqual(s, { ids: [], active: null, preview: null })
}

// openNote opens a single-click note as a preview tab (appended, not replacing)
{
  const start = { [space]: { ids: [noteA, noteB], active: noteA, preview: null } }
  const next = openNote(start, space, noteC)
  assert.deepEqual(next[space].ids, [noteA, noteB, noteC])
  assert.equal(next[space].active, noteC)
  assert.equal(next[space].preview, noteC)
}

// the next single-click open of an unopened note replaces the preview tab
{
  const start = { [space]: { ids: [noteA, noteB, noteC], active: noteC, preview: noteC } }
  const next = openNote(start, space, 'note-d')
  assert.deepEqual(next[space].ids, [noteA, noteB, 'note-d'])
  assert.equal(next[space].active, 'note-d')
  assert.equal(next[space].preview, 'note-d')
}

// openNote activates an already-open id and leaves preview state alone
{
  const start = { [space]: { ids: [noteA, noteB], active: noteB, preview: noteA } }
  const next = openNote(start, space, noteB)
  assert.deepEqual(next[space].ids, [noteA, noteB])
  assert.equal(next[space].active, noteB)
  assert.equal(next[space].preview, noteA)
}

// openNote opens a new tab when requested
{
  const start = { [space]: { ids: [noteA], active: noteA, preview: null } }
  const next = openNote(start, space, noteB, { newTab: true })
  assert.deepEqual(next[space].ids, [noteA, noteB])
  assert.equal(next[space].active, noteB)
  assert.equal(next[space].preview, null)
}

// openNote starts the first tab as a preview when none exist
{
  const next = openNote({}, space, noteA)
  assert.deepEqual(next[space].ids, [noteA])
  assert.equal(next[space].active, noteA)
  assert.equal(next[space].preview, noteA)
}

// openPreview replaces the current preview tab in place of appending
{
  const start = { [space]: { ids: [noteA, noteB], active: noteB, preview: noteB } }
  const next = openPreview(start, space, noteC)
  assert.deepEqual(next[space].ids, [noteA, noteC])
  assert.equal(next[space].active, noteC)
  assert.equal(next[space].preview, noteC)
}

// openPreview replaces a preview tab in the middle at the same index
{
  const start = { [space]: { ids: [noteA, noteB, noteC], active: noteB, preview: noteB } }
  const next = openPreview(start, space, 'note-d')
  assert.deepEqual(next[space].ids, [noteA, 'note-d', noteC])
  assert.equal(next[space].active, 'note-d')
  assert.equal(next[space].preview, 'note-d')
}

// openNewTab does not duplicate ids
{
  const start = { [space]: { ids: [noteA, noteB], active: noteA, preview: null } }
  const next = openNewTab(start, space, noteA)
  assert.deepEqual(next[space].ids, [noteA, noteB])
  assert.equal(next[space].active, noteA)
}

// openNewTab pins a note that was the preview
{
  const start = { [space]: { ids: [noteA, noteB], active: noteA, preview: noteA } }
  const next = openNewTab(start, space, noteA)
  assert.deepEqual(next[space].ids, [noteA, noteB])
  assert.equal(next[space].active, noteA)
  assert.equal(next[space].preview, null)
}

// pinTab clears preview only for the pinned note
{
  const start = { [space]: { ids: [noteA, noteB], active: noteA, preview: noteA } }
  assert.equal(pinTab(start, space, noteB)[space].preview, noteA)
  const next = pinTab(start, space, noteA)
  assert.equal(next[space].preview, null)
  assert.deepEqual(next[space].ids, [noteA, noteB])
}

// activateTab is a no-op for unknown ids
{
  const start = { [space]: { ids: [noteA], active: noteA, preview: null } }
  const next = activateTab(start, space, noteB)
  assert.deepEqual(next[space].ids, [noteA])
  assert.equal(next[space].active, noteA)
}

// closeTab removes the tab and activates the one to the left
{
  const start = { [space]: { ids: [noteA, noteB, noteC], active: noteC, preview: null } }
  const { snapshot, activated } = closeTab(start, space, noteB)
  assert.deepEqual(snapshot[space].ids, [noteA, noteC])
  assert.equal(snapshot[space].active, noteC)
  assert.equal(activated, noteC)
}

// closeTab of the active tab falls back to the previous tab
{
  const start = { [space]: { ids: [noteA, noteB, noteC], active: noteB, preview: null } }
  const { snapshot } = closeTab(start, space, noteB)
  assert.deepEqual(snapshot[space].ids, [noteA, noteC])
  assert.equal(snapshot[space].active, noteA)
}

// closing the last tab removes the space entry
{
  const start = { [space]: { ids: [noteA], active: noteA, preview: noteA } }
  const { snapshot } = closeTab(start, space, noteA)
  assert.equal(snapshot[space], undefined)
}

// closing the preview tab clears the preview
{
  const start = { [space]: { ids: [noteA, noteB], active: noteA, preview: noteA } }
  const { snapshot } = closeTab(start, space, noteA)
  assert.equal(snapshot[space].preview, null)
  assert.equal(snapshot[space].active, noteB)
}

// closeOthers keeps only the selected tab and clears a closed preview
{
  const start = { [space]: { ids: [noteA, noteB, noteC], active: noteC, preview: noteA } }
  const next = closeOthers(start, space, noteB)
  assert.deepEqual(next[space].ids, [noteB])
  assert.equal(next[space].active, noteB)
  assert.equal(next[space].preview, null)
}

// closeToTheRight closes tabs after the anchor and clears a removed preview
{
  const start = { [space]: { ids: [noteA, noteB, noteC], active: noteA, preview: noteC } }
  const next = closeToTheRight(start, space, noteA)
  assert.deepEqual(next[space].ids, [noteA])
  assert.equal(next[space].active, noteA)
  assert.equal(next[space].preview, null)
}

// reorderTabs moves ids
{
  const start = { [space]: { ids: [noteA, noteB, noteC], active: noteA, preview: null } }
  const next = reorderTabs(start, space, 2, 0)
  assert.deepEqual(next[space].ids, [noteC, noteA, noteB])
}

// reorderTabs guards invalid indices
{
  const start = { [space]: { ids: [noteA, noteB, noteC], active: noteA, preview: null } }
  let next = reorderTabs(start, space, -1, 0)
  assert.deepEqual(next[space].ids, [noteA, noteB, noteC])
  next = reorderTabs(start, space, 0, 5)
  assert.deepEqual(next[space].ids, [noteA, noteB, noteC])
}

// cycleNext wraps forward
{
  const start = { [space]: { ids: [noteA, noteB, noteC], active: noteA, preview: null } }
  let next = cycleNext(start, space)
  assert.equal(next[space].active, noteB)
  next = cycleNext(next, space)
  assert.equal(next[space].active, noteC)
  next = cycleNext(next, space)
  assert.equal(next[space].active, noteA)
}

// cyclePrevious wraps backward
{
  const start = { [space]: { ids: [noteA, noteB], active: noteA, preview: null } }
  const next = cyclePrevious(start, space)
  assert.equal(next[space].active, noteB)
}

// cycling with one or zero tabs is a no-op
{
  const zero = { [space]: { ids: [], active: null, preview: null } }
  assert.deepEqual(cycleNext(zero, space), zero)
  const one = { [space]: { ids: [noteA], active: noteA, preview: null } }
  assert.deepEqual(cycleNext(one, space), one)
}

// jumpTab respects 1-based indexing and clamps
{
  const start = { [space]: { ids: [noteA, noteB, noteC], active: noteC, preview: null } }
  assert.equal(jumpTab(start, space, 1)[space].active, noteA)
  assert.equal(jumpTab(start, space, 2)[space].active, noteB)
  assert.equal(jumpTab(start, space, 9)[space].active, noteC)
  assert.equal(jumpTab(start, space, 0)[space].active, noteA)
}

// pruneMissing drops unavailable ids while preserving active sanity and clearing preview
{
  const start = {
    [space]: { ids: [noteA, noteB], active: noteA, preview: noteB },
    'space-2': { ids: [noteC], active: noteC, preview: null }
  }
  const next = pruneMissing(start, new Set([noteA]))
  assert.deepEqual(next[space].ids, [noteA])
  assert.equal(next[space].active, noteA)
  assert.equal(next[space].preview, null)
  assert.equal(next['space-2'], undefined)
}

const regular = (...ids) => ids.reduce((tabs, id) => openNewTab(tabs, space, id), {})
const join = (tabs, id, side = 'right') => joinTabs(tabs, space, id, side)
const state = (tabs) => tabs[space]

test('a joined tab is one strip item and keeps its focus and divider when revisited', () => {
  let tabs = join(regular('a', 'b', 'c', 'd'), 'c', 'left')
  tabs = resizePair(tabs, space, 'd', 63)
  tabs = activateTab(tabs, space, 'a')
  tabs = join(tabs, 'b')
  assert.deepEqual(tabItems(state(tabs)), ['a', 'c'])
  assert.deepEqual(visiblePanes(state(tabs), false), { left: 'a', right: 'b' })
  tabs = cycleNext(tabs, space)
  assert.equal(state(tabs).active, 'c')
  assert.equal(pairFor(state(tabs), 'd').ratio, 63)
  assert.deepEqual(visiblePanes(state(tabs), true), { left: 'c', right: null })
  tabs = activateTab(tabs, space, 'd')
  assert.deepEqual(visiblePanes(state(tabs), true), { left: null, right: 'd' })
  assert.deepEqual(visiblePanes(state(tabs), false), { left: 'c', right: 'd' })
  assert.equal(state(cyclePrevious(tabs, space)).active, 'b')
  assert.equal(state(jumpTab(tabs, space, 2)).active, 'd')
})

test('opening and dropping replace the intended half, reunite open notes, and preserve pinned replacements', () => {
  let tabs = join(regular('a', 'b', 'c'), 'b')
  assert.equal(state(openNote(tabs, space, 'c')).active, 'c')
  tabs = openNote(tabs, space, 'a', { newTab: true })
  assert.deepEqual(state(tabs).ids, ['c', 'a', 'b'])
  tabs = openNote(tabs, space, 'c')
  assert.equal(state(tabs).active, 'c')
  assert.deepEqual(state(tabs).ids, ['c', 'a', 'b'])
  tabs = join(tabs, 'b', 'left')
  assert.deepEqual(state(tabs).ids, ['b', 'a', 'c'])
  assert.equal(new Set(state(tabs).ids).size, 3)
  const preview = join(openNote(regular('a'), space, 'preview'), 'a')
  assert.deepEqual(state(join(preview, 'b', 'left')).ids, ['b', 'a'])
})

test('closing, separating, swapping, and reordering operate on joined strip items', () => {
  const tabs = join(regular('a', 'c', 'b'), 'c')
  const swapped = changePair(resizePair(tabs, space, 'b', 95), space, 'b', 'swap')
  assert.deepEqual(state(swapped).ids, ['a', 'c', 'b'])
  assert.equal(pairFor(state(swapped), 'b').ratio, 30)
  assert.equal(state(swapped).active, 'c')
  assert.deepEqual(tabItems(state(resizePair(swapped, space, 'c', 50))), ['a', 'c'])
  assert.equal(pairFor(state(resizePair(swapped, space, 'c', 50)), 'b').ratio, 50)
  assert.deepEqual(tabItems(state(reorderTabs(tabs, space, 1, 0))), ['b', 'a'])
  assert.deepEqual(state(closeOthers(tabs, space, 'c')).ids, ['b', 'c'])
  assert.deepEqual(state(closeToTheRight(reorderTabs(tabs, space, 1, 0), space, 'c')).ids, ['b', 'c'])
  assert.deepEqual(tabItems(state(changePair(tabs, space, 'c', 'separate'))), ['a', 'b', 'c'])
  const closed = closeTab(tabs, space, 'c').snapshot
  assert.equal(state(closed).active, 'b')
  assert.deepEqual(visiblePanes(state(closed), false), { left: 'b', right: null })
  assert.deepEqual(state(changePair(tabs, space, 'c', 'closeLeft')).ids, ['a', 'c'])
  assert.deepEqual(state(changePair(tabs, space, 'b', 'closeRight')).ids, ['a', 'b'])
})

test('moving a half out of another pair keeps its partner as a normal tab', () => {
  let tabs = join(regular('a', 'b'), 'c')
  tabs = activateTab(tabs, space, 'a')
  tabs = join(tabs, 'd')
  tabs = openNote(tabs, space, 'b')
  assert.deepEqual(state(tabs).ids, ['a', 'b', 'd', 'c'])
  assert.deepEqual(tabItems(state(tabs)), ['a', 'd', 'c'])
})

test('saved pairs round-trip, corrupt entries preserve tabs, and legacy split migration is idempotent', () => {
  const initial = regular('a', 'b')
  const legacy = JSON.stringify({ spaceId: space, noteId: 'a' })
  const migrated = migrateSplit(initial, legacy)
  assert.equal(state(migrated).active, 'b')
  assert.deepEqual(visiblePanes(state(migrated), false), { left: 'b', right: 'a' })
  assert.equal(migrateSplit(migrated, legacy), migrated)
  assert.equal(migrateSplit(initial, '{"spaceId":null}'), initial)
  const saved = resizePair(activateTab(migrated, space, 'a'), space, 'b', 34)
  assert.deepEqual(loadTabs(JSON.stringify(saved)), saved)
  const corrupted = JSON.stringify({
    bad: null,
    [space]: { ids: ['a', false, 'b', 'a'], pairs: [{ left: 'b', right: 'lost', focused: 'right' }] }
  })
  assert.deepEqual(state(loadTabs(corrupted)).ids, ['a', 'b'])
  const pruned = pruneMissing(saved, new Set(['b']))
  assert.deepEqual(visiblePanes(state(pruned), false), { left: 'b', right: null })
})

console.log('PASS tabs.test.mjs')
