// Pure-logic tests for the Home list builder (redesign 8b): pinned section
// first, then every other note by last updated; deleted notes skipped; a
// section is omitted when it would be empty; nothing is truncated.
import assert from 'node:assert/strict'
import { buildHomeList } from '../src/homeList.ts'

const note = (noteId, pinned, updatedAt, deleted = false) => ({
  noteId,
  pinned,
  updatedAt,
  deleted,
  name: noteId,
  folderId: 'f1'
})

const labels = (items) => items.map((i) => (i.kind === 'section' ? i.title : i.note.noteId))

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

console.log('home-list.test: ok')
