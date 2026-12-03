const test = require('brittle')
const b4a = require('b4a')
const Y = require('yjs')
const { deflateSync, inflateSync } = require('fflate')
const { getNoteText } = require('../lib/reader')
const { fakeView, newId } = require('./helpers')

test('yjs mergeUpdates is order-independent and lossless', function (t) {
  const base = new Y.Doc()
  base.getText('md').insert(0, 'hello')

  const a = new Y.Doc()
  Y.applyUpdate(a, Y.encodeStateAsUpdate(base))
  const b = new Y.Doc()
  Y.applyUpdate(b, Y.encodeStateAsUpdate(base))

  a.getText('md').insert(5, ' world')
  b.getText('md').insert(5, '!!')

  const ua = Y.encodeStateAsUpdate(a)
  const ub = Y.encodeStateAsUpdate(b)

  const m1 = Y.mergeUpdates([ua, ub])
  const m2 = Y.mergeUpdates([ub, ua])

  const d1 = new Y.Doc()
  Y.applyUpdate(d1, m1)
  const d2 = new Y.Doc()
  Y.applyUpdate(d2, m2)

  const s1 = d1.getText('md').toString()
  const s2 = d2.getText('md').toString()
  t.ok(s1.includes('world'), 'world survived')
  t.ok(s1.includes('!!'), '!! survived')
  t.is(s2, s1, 'merge order-independent')
})

test('fflate deflate/inflate round-trip', function (t) {
  const input = b4a.from('compress me '.repeat(100))
  const deflated = b4a.from(deflateSync(input))
  t.ok(deflated.byteLength < input.byteLength, 'compressible input shrinks')
  const restored = b4a.from(inflateSync(deflated))
  t.is(b4a.toString(restored), b4a.toString(input))
})

test('getNoteText merges yu updates including deflated ones', async function (t) {
  const view = fakeView()
  const noteId = 'aa'.repeat(16)

  const a = new Y.Doc()
  a.getText('md').insert(0, 'Hello ')
  const b = new Y.Doc()
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  b.getText('md').insert(6, 'world')

  const ua = Y.encodeStateAsUpdate(a)
  const ub = Y.encodeStateAsUpdate(b)

  // store ua raw, ub deflated
  await view.put('yu/' + noteId + '/' + newId(), { update: b4a.toString(ua, 'base64'), z: 0 })
  await view.put('yu/' + noteId + '/' + newId(), { update: b4a.toString(b4a.from(deflateSync(ub)), 'base64'), z: 1 })

  const text = await getNoteText(view, noteId)
  t.is(text, 'Hello world')
})
