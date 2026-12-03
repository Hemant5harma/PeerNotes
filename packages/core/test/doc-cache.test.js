const test = require('brittle')
const b4a = require('b4a')
const Y = require('yjs')
const DocCache = require('../lib/doc-cache')
const { PeerNotesError } = require('../lib/errors')

function document(t, text = '') {
  const doc = new Y.Doc({ gc: true })
  t.teardown(() => doc.destroy())
  doc.getText('md').insert(0, text)
  return doc
}

function cacheFor(t, options = {}) {
  const cache = new DocCache({ load: async () => null, ...options })
  t.teardown(() => cache.clear())
  return cache
}

function state(doc) {
  return b4a.from(Y.encodeStateAsUpdate(doc))
}

test('doc cache: concurrent gets share one load and document', async function (t) {
  const source = document(t, 'loaded text')
  let finishLoad
  let loads = 0
  const cache = cacheFor(t, {
    load: async (spaceId, noteId) => {
      loads++
      t.is(spaceId, 'space')
      t.is(noteId, 'note')
      return new Promise((resolve) => {
        finishLoad = resolve
      })
    }
  })
  const first = cache.get('space', 'note')
  const second = cache.get('space', 'note')
  t.is(loads, 1)
  finishLoad(state(source))
  const [a, b] = await Promise.all([first, second])
  t.is(a, b)
  t.is(await cache.get('space', 'note'), a)
  t.is(await cache.text('space', 'note'), 'loaded text')
  t.is(loads, 1)
  t.is(a.gc, true)
})

test('doc cache: has checks residency without loading', async (t) => {
  let loads = 0
  const cache = cacheFor(t, {
    load: async () => {
      loads++
      return null
    }
  })
  t.absent(cache.has('space', 'note'))
  t.is(loads, 0)
  await cache.get('space', 'note')
  t.ok(cache.has('space', 'note'))
  cache.dropSpace('space')
  t.absent(cache.has('space', 'note'))
  t.is(loads, 1)
})

test('doc cache: apply returns new content and suppresses duplicates', async function (t) {
  const source = document(t, 'hello')
  const update = state(source)
  const cache = cacheFor(t)
  const added = await cache.apply('space', 'note', update, 'live')
  t.ok(b4a.isBuffer(added))
  const receiver = document(t)
  Y.applyUpdate(receiver, added)
  t.is(receiver.getText('md').toString(), 'hello')
  t.is(await cache.apply('space', 'note', update, 'durable'), null)
  t.is(await cache.text('space', 'note'), 'hello')

  const loaded = cacheFor(t, { load: async () => update })
  t.is(await loaded.apply('space', 'note', update), null, 'loaded state already contains the update')
})

test('doc cache: apply emits only the delta in one transaction with its origin', async function (t) {
  const source = document(t, 'base')
  const initial = state(source)
  const cache = cacheFor(t, { load: async () => initial })
  const cached = await cache.get('space', 'note')
  const origin = { source: 'live' }
  let events = 0
  let transactions = 0
  cached.on('update', (update, actualOrigin) => {
    events++
    t.is(actualOrigin, origin)
  })
  cached.on('afterTransaction', (transaction) => {
    transactions++
    t.is(transaction.origin, origin)
  })
  const vector = Y.encodeStateVector(source)
  source.getText('md').insert(4, ' new')
  const expected = b4a.from(Y.encodeStateAsUpdate(source, vector))
  const added = await cache.apply('space', 'note', state(source), origin)
  t.alike(added, expected, 'full incoming state yields only new structs')
  t.is(events, 1)
  t.is(transactions, 1)
  t.is(await cache.text('space', 'note'), 'base new')
})

test('doc cache: concurrent edits converge to a direct merge', async function (t) {
  const base = document(t, 'hello')
  const initial = state(base)
  const a = document(t)
  const b = document(t)
  Y.applyUpdate(a, initial)
  Y.applyUpdate(b, initial)
  a.getText('md').insert(5, ' world')
  b.getText('md').insert(5, ' 🌍')
  const ua = state(a)
  const ub = state(b)
  const direct = document(t)
  Y.applyUpdate(direct, Y.mergeUpdates([initial, ua, ub]))
  const cache = cacheFor(t, { load: async () => initial })
  const results = await Promise.all([cache.apply('space', 'note', ua, 'a'), cache.apply('space', 'note', ub, 'b')])
  t.ok(results.every(b4a.isBuffer))
  t.is(await cache.text('space', 'note'), direct.getText('md').toString())
})

test('doc cache: deletion is new content once', async function (t) {
  const source = document(t, 'hello')
  const cache = cacheFor(t, { load: async () => state(source) })
  await cache.get('space', 'note')
  const vector = Y.encodeStateVector(source)
  source.getText('md').delete(0, 2)
  const deletion = b4a.from(Y.encodeStateAsUpdate(source, vector))
  t.ok(await cache.apply('space', 'note', deletion))
  t.is(await cache.text('space', 'note'), 'llo')
  t.is(await cache.apply('space', 'note', deletion), null)
})

test('doc cache: state vector diff transfers only missing content', async function (t) {
  const source = document(t, 'complete text')
  const cache = cacheFor(t, { load: async () => state(source) })
  const vector = await cache.stateVector('space', 'note')
  t.ok(b4a.isBuffer(vector))
  t.alike(vector, b4a.from(Y.encodeStateVector(source)))
  const currentDiff = await cache.diff('space', 'note', vector)
  const current = document(t)
  Y.applyUpdate(current, state(source))
  let changes = 0
  current.on('update', () => {
    changes++
  })
  Y.applyUpdate(current, currentDiff)
  t.is(changes, 0, 'current vector produces no new content')
  const empty = document(t)
  const fullDiff = await cache.diff('space', 'note', b4a.from(Y.encodeStateVector(empty)))
  t.ok(b4a.isBuffer(fullDiff))
  Y.applyUpdate(empty, fullDiff)
  t.is(empty.getText('md').toString(), 'complete text')
})

test('doc cache: entry limit evicts the least recently accessed document', async function (t) {
  const loads = []
  const cache = cacheFor(t, {
    maxEntries: 2,
    load: async (space, note) => {
      loads.push(note)
      return null
    }
  })
  const a = await cache.get('space', 'a')
  const b = await cache.get('space', 'b')
  await cache.text('space', 'a')
  const c = await cache.get('space', 'c')
  t.is(b.isDestroyed, true)
  t.is(a.isDestroyed, false)
  t.is(c.isDestroyed, false)
  t.is(await cache.get('space', 'a'), a)
  t.not(await cache.get('space', 'b'), b)
  t.alike(loads, ['a', 'b', 'c', 'b'])
})

test('doc cache: encoded byte limit evicts LRU documents', async function (t) {
  const source = document(t, 'x'.repeat(100))
  const update = state(source)
  const cache = cacheFor(t, { maxEntries: 10, maxBytes: update.length * 2, load: async () => update })
  const a = await cache.get('space', 'a')
  const b = await cache.get('space', 'b')
  await cache.stateVector('space', 'a')
  const c = await cache.get('space', 'c')
  t.is(b.isDestroyed, true)
  t.is(a.isDestroyed, false)
  t.is(c.isDestroyed, false)
})

test('doc cache: applies update byte accounting and evicts after growth', async function (t) {
  const source = document(t, 'x'.repeat(100))
  const update = state(source)
  const cache = cacheFor(t, { maxBytes: update.length + 2 })
  const a = await cache.get('space', 'a')
  const b = await cache.get('space', 'b')
  t.ok(await cache.apply('space', 'b', update))
  t.is(a.isDestroyed, true)
  t.is(b.isDestroyed, false)
  t.is(await cache.text('space', 'b'), 'x'.repeat(100))
})

test('doc cache: pins work before loading and are ref-counted', async function (t) {
  const cache = cacheFor(t, { maxEntries: 1, maxBytes: 2 })
  cache.pin('space', 'a')
  cache.pin('space', 'a')
  const a = await cache.get('space', 'a')
  const b = await cache.get('space', 'b')
  t.is(a.isDestroyed, false)
  t.is(b.isDestroyed, true)
  cache.unpin('space', 'a')
  const source = document(t, 'pinned beyond the byte budget')
  await cache.apply('space', 'a', state(source))
  t.is(a.isDestroyed, false, 'one remaining pin protects both budgets')
  cache.unpin('space', 'a')
  t.is(a.isDestroyed, true)
  cache.unpin('space', 'a')
})

test('doc cache: dropSpace destroys only documents in that space', async function (t) {
  const cache = cacheFor(t)
  cache.pin('a', 'one')
  const a1 = await cache.get('a', 'one')
  const a2 = await cache.get('a', 'two')
  const b1 = await cache.get('b', 'one')
  cache.dropSpace('a')
  t.is(a1.isDestroyed, true)
  t.is(a2.isDestroyed, true)
  t.is(b1.isDestroyed, false)
  t.is(await cache.get('b', 'one'), b1)
  t.not(await cache.get('a', 'one'), a1)
})

test('doc cache: drop and clear destroy documents and remove pins', async function (t) {
  const cache = cacheFor(t, { maxEntries: 1 })
  cache.pin('space', 'a')
  const a = await cache.get('space', 'a')
  cache.drop('space', 'a')
  t.is(a.isDestroyed, true)
  const replacement = await cache.get('space', 'a')
  const b = await cache.get('space', 'b')
  t.is(replacement.isDestroyed, true, 'drop removed its pin')
  cache.pin('space', 'b')
  cache.clear()
  t.is(b.isDestroyed, true)
  const newB = await cache.get('space', 'b')
  await cache.get('space', 'c')
  t.is(newB.isDestroyed, true, 'clear removed its pin')
})

test('doc cache: dropped in-flight loads cannot repopulate the cache', async function (t) {
  for (const invalidate of ['drop', 'dropSpace', 'clear']) {
    let finishLoad
    let loads = 0
    const cache = cacheFor(t, {
      load: async () => {
        loads++
        if (loads === 1)
          return new Promise((resolve) => {
            finishLoad = resolve
          })
        return null
      }
    })
    const pending = cache.get('space', 'note')
    const rejected = t.exception(pending, { code: 'NOT_READY' })
    cache[invalidate]('space', 'note')
    const fresh = await cache.get('space', 'note')
    finishLoad(null)
    await rejected
    t.is(await cache.get('space', 'note'), fresh)
    t.is(loads, 2)
  }
})

test('doc cache: failed loads can be retried', async function (t) {
  let loads = 0
  const failure = new Error('load failed')
  const cache = cacheFor(t, {
    load: async () => {
      if (++loads === 1) throw failure
      return null
    }
  })
  await t.exception(cache.get('space', 'note'), failure)
  t.is(await cache.text('space', 'note'), '')
  t.is(loads, 2)
})

test('doc cache: invalid state vectors throw INVALID_INPUT', async function (t) {
  const cache = cacheFor(t)
  for (const vector of [null, 'bad', b4a.alloc(0), b4a.from([255]), b4a.from([1, 1]), b4a.from([0, 1])]) {
    const error = await cache.diff('space', 'note', vector).then(
      () => null,
      (error) => error
    )
    t.ok(error instanceof PeerNotesError)
    t.is(error && error.code, 'INVALID_INPUT')
  }
})

test('doc cache: invalid caller inputs throw PeerNotesError', async function (t) {
  t.exception(() => new DocCache(), { code: 'INVALID_INPUT' })
  t.exception(() => new DocCache({ load: async () => null, maxEntries: -1 }), { code: 'INVALID_INPUT' })
  const cache = cacheFor(t)
  await t.exception(cache.get('', 'note'), { code: 'INVALID_INPUT' })
  await t.exception(cache.apply('space', 'note', b4a.from([255])), { code: 'INVALID_INPUT' })
  t.is(await cache.text('space', 'note'), '')
})
