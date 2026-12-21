import assert from 'node:assert/strict'
import { safeUndo, tabsAfterList, tabsAfterUndoCreate } from '../src/tabsAfterList.ts'
import { joinTabs, pairFor } from '../src/shell/tabs.ts'

const snap = () => ({
  s1: { ids: ['a', 'b', 'c'], active: 'b', preview: null },
  s2: { ids: ['x'], active: 'x', preview: null }
})

// A failed list keeps every tab.
{
  const prev = snap()
  assert.equal(tabsAfterList(prev, 's1', null), prev)
}

// A successful list closes only tabs for notes that are gone.
{
  const out = tabsAfterList(snap(), 's1', [{ noteId: 'a' }, { noteId: 'c' }])
  assert.deepEqual(out.s1.ids, ['a', 'c'])
  assert.equal(out.s1.active, 'c')
  assert.deepEqual(out.s2.ids, ['x'])
}

// All present: unchanged object.
{
  const prev = snap()
  assert.equal(tabsAfterList(prev, 's1', [{ noteId: 'a' }, { noteId: 'b' }, { noteId: 'c' }]), prev)
}

// Empty successful list drops the space entry.
{
  const out = tabsAfterList(snap(), 's1', [])
  assert.equal(out.s1, undefined)
  assert.deepEqual(out.s2.ids, ['x'])
}

// Undo of a new note removes only that tab.
{
  const prev = { s1: { ids: ['a', 'b', 'c', 'd', 'new'], active: 'new', preview: null } }
  const out = tabsAfterUndoCreate(prev, 's1', 'new')
  assert.deepEqual(out.s1.ids, ['a', 'b', 'c', 'd'])
}

// safeUndo reports errors instead of throwing.
{
  const errors = []
  await safeUndo(
    async () => {
      throw new Error('boom')
    },
    (e) => errors.push(e.message)
  )()
  assert.deepEqual(errors, ['boom'])
  let ran = false
  await safeUndo(
    async () => {
      ran = true
    },
    () => assert.fail('no error expected')
  )()
  assert.ok(ran)
}

// A failed refresh keeps a pair. A confirmed remote deletion leaves its partner active
// at the same strip position and preserves every tab in the other space.
{
  const before = snap()
  before.s1.preview = 'b'
  const start = joinTabs(before, 's1', 'c', 'right')
  assert.equal(tabsAfterList(start, 's1', null), start)
  assert.ok(pairFor(start.s1, 'c'))
  const next = tabsAfterList(start, 's1', [{ noteId: 'a' }, { noteId: 'b' }])
  assert.deepEqual(next.s1.ids, ['a', 'b'])
  assert.equal(next.s1.active, 'b')
  assert.equal(next.s1.preview, null)
  assert.equal(pairFor(next.s1, 'b'), undefined)
  assert.equal(next.s2, start.s2)
}

console.log('tabs-after-list ok')
