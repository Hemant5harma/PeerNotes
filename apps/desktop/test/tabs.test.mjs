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
  pruneMissing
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

console.log('PASS tabs.test.mjs')
