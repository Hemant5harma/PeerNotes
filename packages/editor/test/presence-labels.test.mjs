// Tests for the remote-cursor label logic and the shell's bridge callbacks.

import assert from 'node:assert/strict'
import { computeActiveLabels, labelKey, LABEL_ACTIVE_MS } from '../src/presence-labels.ts'
import { shellCallbacks } from '../src/bridge.ts'

const user = (name, color) => ({ user: { name, color } })
const states = new Map([
  [1, user('Local', 'red')],
  [2, user('Alice', 'blue')],
  [3, user('Bob', 'green')],
  [4, {}]
])

// Active within the window, expired afterwards; local client is skipped.
{
  const last = new Map([
    [1, 1000],
    [2, 1000],
    [3, 2000],
    [4, 1000]
  ])
  const r = computeActiveLabels(states, last, 1, 2500)
  assert.deepEqual([...r.active].sort(), [labelKey('Alice', 'blue'), labelKey('Bob', 'green')].sort())
  assert.equal(r.nextExpiry, 1000 + LABEL_ACTIVE_MS)

  const later = computeActiveLabels(states, last, 1, 1000 + LABEL_ACTIVE_MS)
  assert.deepEqual([...later.active], [labelKey('Bob', 'green')])
  assert.equal(later.nextExpiry, 2000 + LABEL_ACTIVE_MS)

  const none = computeActiveLabels(states, last, 1, 2000 + LABEL_ACTIVE_MS)
  assert.equal(none.active.size, 0)
  assert.equal(none.nextExpiry, null)
}

// Clients without a recorded change are inactive; same name+colour merge.
{
  const r = computeActiveLabels(states, new Map(), 1, 10)
  assert.equal(r.active.size, 0)
  const dup = new Map([
    [2, user('Sam', 'blue')],
    [3, user('Sam', 'blue')]
  ])
  const d = computeActiveLabels(dup, new Map([[3, 100]]), 1, 200)
  assert.deepEqual([...d.active], [labelKey('Sam', 'blue')])
}

// Colour normaliser is applied to awareness colours.
{
  const r = computeActiveLabels(states, new Map([[2, 0]]), 1, 1, 3000, (c) => c.toUpperCase())
  assert.deepEqual([...r.active], [labelKey('Alice', 'BLUE')])
}

// Shell callbacks post the expected bridge messages (presence regression).
{
  const posted = []
  const cb = shellCallbacks((m) => posted.push(m))
  cb.onPresence('abc')
  cb.onLocalUpdate('u', 't')
  cb.onOpenWikilink('Note')
  cb.onOpenLink('https://x.test')
  cb.onContext({ a: 1 })
  cb.onOpenImage('h')
  assert.deepEqual(posted, [
    { type: 'presence', payload: { update: 'abc' } },
    { type: 'localUpdate', payload: { updateB64: 'u', text: 't' } },
    { type: 'openWikilink', payload: { target: 'Note' } },
    { type: 'openLink', payload: { href: 'https://x.test' } },
    { type: 'context', payload: { a: 1 } },
    { type: 'openImage', payload: { hash: 'h' } }
  ])
}

console.log('presence-labels tests passed')
