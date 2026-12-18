import assert from 'node:assert/strict'
import { SaveQueue } from '../src/saveQueue.ts'

const merge = (list) => list.join('+')

function make(send, events = []) {
  return new SaveQueue({
    send,
    merge,
    onStart: (id) => events.push(`start:${id}`),
    onSettled: (id, err) => events.push(`${err ? 'fail' : 'ok'}:${id}`)
  })
}

// Saves carry the note id they were queued for, never another note's.
{
  const sent = []
  const q = make(async (s, n, u) => {
    sent.push([s, n, u])
  })
  await q.push('s1', 'A', 'a1')
  await q.push('s1', 'B', 'b1')
  assert.deepEqual(sent, [
    ['s1', 'A', 'a1'],
    ['s1', 'B', 'b1']
  ])
}

// A failed save for A is requeued under A only and retried for A only.
{
  const sent = []
  let failA = true
  const q = make(async (s, n, u) => {
    sent.push([n, u])
    if (n === 'A' && failA) throw new Error('offline')
  })
  await q.push('s1', 'A', 'a1')
  assert.equal(q.hasUnsent('A'), true)
  assert.equal(q.hasUnsent('B'), false)
  await q.push('s1', 'B', 'b1') // B is unaffected by A's failure
  assert.deepEqual(sent.at(-1), ['B', 'b1'])
  failA = false
  await q.flush()
  assert.deepEqual(sent.at(-1), ['A', 'a1'])
  assert.equal(q.hasUnsent('A'), false)
  // B was sent exactly once
  assert.equal(sent.filter(([n]) => n === 'B').length, 1)
}

// A later edit for A is merged with the failed one.
{
  const sent = []
  let fail = true
  const q = make(async (s, n, u) => {
    sent.push(u)
    if (fail) throw new Error('x')
  })
  await q.push('s', 'A', 'a1')
  fail = false
  await q.push('s', 'A', 'a2')
  assert.deepEqual(sent, ['a1', 'a1+a2'])
}

// flush() awaits an in-flight save (flushBody must not return early).
{
  let release
  let done = false
  const q = make(
    () =>
      new Promise((r) => {
        release = () => {
          done = true
          r()
        }
      })
  )
  void q.push('s', 'A', 'a1')
  const f = q.flush().then(() => {
    assert.equal(done, true)
  })
  release()
  await f
}

// saving counter stays balanced across success and failure.
{
  const events = []
  const q = make(async (s, n) => {
    if (n === 'X') throw new Error('x')
  }, events)
  await q.push('s', 'A', '1')
  await q.push('s', 'X', '1')
  assert.deepEqual(events, ['start:A', 'ok:A', 'start:X', 'fail:X'])
}

// hasAnyUnsent: true while any note has a failed update, false once it is resent.
{
  let fail = true
  const q = make(async (s, n) => {
    if (n === 'A' && fail) throw new Error('a')
  }, [])
  assert.equal(q.hasAnyUnsent(), false)
  await q.push('s', 'A', '1')
  assert.equal(q.hasAnyUnsent(), true)
  await q.push('s', 'B', '1') // B succeeds, but A is still unsent
  assert.equal(q.hasAnyUnsent(), true)
  fail = false
  await q.flush()
  assert.equal(q.hasAnyUnsent(), false)
}

console.log('save-queue tests passed')

await import('./realtime.test.mjs')
await import('./quit-flush.test.mjs')
