// Tests for src/screenMemory.ts (fix-mobile-remount-state): App.tsx renders
// only the top route of the nav stack, so screens unmount when another is
// pushed and remount on the way back. The module keeps per-screen state alive
// for the app run: the last search query, each note's editor mode (bounded,
// oldest evicted), note excerpts keyed by noteId + updatedAt, and a
// once-per-app-run mark for the editor's scrollTo jump.
import assert from 'node:assert/strict'
import {
  __resetScreenMemory,
  excerptKey,
  getEditorMode,
  getExcerpt,
  getLastSearchQuery,
  markScrollApplied,
  setEditorMode,
  setExcerpt,
  setLastSearchQuery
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

// Excerpt cache: the key mixes the note id with its updatedAt, so a changed
// note misses the cache and an unchanged one hits it.
__resetScreenMemory()
const sameNote = excerptKey('n1', 100)
const editedNote = excerptKey('n1', 101)
assert.notEqual(sameNote, editedNote)
assert.equal(getExcerpt(sameNote), undefined)
setExcerpt(sameNote, 'first words of the body')
assert.equal(getExcerpt(sameNote), 'first words of the body')
assert.equal(getExcerpt(editedNote), undefined)
setExcerpt(editedNote, 'new words')
assert.equal(getExcerpt(sameNote), 'first words of the body')
assert.equal(getExcerpt(editedNote), 'new words')

// markScrollApplied: true the first time a scrollTo is shown, false on a
// remount with the same (space, note, line) — and other keys are independent.
__resetScreenMemory()
assert.equal(markScrollApplied('s1:n1:42'), true)
assert.equal(markScrollApplied('s1:n1:42'), false)
assert.equal(markScrollApplied('s1:n1:43'), true)
assert.equal(markScrollApplied('s1:n2:42'), true)

// __resetScreenMemory clears everything, like a fresh app run.
setLastSearchQuery('leftover')
setEditorMode('s', 'n', 'reading')
setExcerpt(excerptKey('n', 1), 'text')
markScrollApplied('k')
__resetScreenMemory()
assert.equal(getLastSearchQuery(), '')
assert.equal(getEditorMode('s', 'n'), undefined)
assert.equal(getExcerpt(excerptKey('n', 1)), undefined)
assert.equal(markScrollApplied('k'), true)

console.log('screen-memory.test: ok')
