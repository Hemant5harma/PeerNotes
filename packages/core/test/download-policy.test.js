const test = require('brittle')
const b4a = require('b4a')
const { shouldDownload, SmartCache, purgeDue } = require('../lib/download-policy')

const MIB = 1024 * 1024
const DAY = 24 * 60 * 60 * 1000

test('everything downloads every attachment regardless of size or network', function (t) {
  t.ok(shouldDownload('everything', { size: 200 * MIB }, { unmetered: false }))
  t.ok(shouldDownload('everything', { size: 1 }, { unmetered: true }))
  t.ok(shouldDownload('everything', { size: 10 * MIB, keepOffline: false }, { unmetered: false }))
})

test('on-demand downloads only keepOffline attachments', function (t) {
  t.ok(shouldDownload('on-demand', { size: 10 * MIB, keepOffline: true }, { unmetered: false }))
  t.ok(shouldDownload('on-demand', { size: 500 * MIB, keepOffline: true }, { unmetered: true }))
  t.absent(shouldDownload('on-demand', { size: 1, keepOffline: false }, { unmetered: true }))
  t.absent(shouldDownload('on-demand', { size: 1 }, { unmetered: true }))
})

test('smart auto-downloads small attachments on unmetered networks only', function (t) {
  t.ok(shouldDownload('smart', { size: 4 * MIB }, { unmetered: true }))
  t.ok(shouldDownload('smart', { size: 5 * MIB - 1 }, { unmetered: true }), 'just under 5 MiB is small')
  t.absent(shouldDownload('smart', { size: 5 * MIB }, { unmetered: true }), 'exactly 5 MiB is not small')
  t.absent(shouldDownload('smart', { size: 50 * MIB }, { unmetered: true }))
  t.absent(shouldDownload('smart', { size: 1 }, { unmetered: false }), 'metered: never auto-download')
})

test('smart always downloads keepOffline attachments', function (t) {
  t.ok(shouldDownload('smart', { size: 50 * MIB, keepOffline: true }, { unmetered: true }))
  t.ok(
    shouldDownload('smart', { size: 50 * MIB, keepOffline: true }, { unmetered: false }),
    'keepOffline wins over metered'
  )
})

test('thumbnails always download, in every policy and on every network', function (t) {
  for (const policy of ['everything', 'smart', 'on-demand']) {
    t.ok(
      shouldDownload(policy, { size: 32 * 1024, isThumbnail: true, keepOffline: false }, { unmetered: false }),
      policy
    )
    t.ok(
      shouldDownload(policy, { size: 64 * 1024, isThumbnail: true }, { unmetered: false }),
      policy + ': even an oversized thumbnail'
    )
  }
})

test('unknown policy and missing attachment never auto-download', function (t) {
  t.absent(shouldDownload('sometimes', { size: 1 }, { unmetered: true }))
  t.absent(shouldDownload(undefined, { size: 1 }, { unmetered: true }))
  t.absent(shouldDownload('smart', null, { unmetered: true }))
})

test('SmartCache evicts least-recently-used entries first', function (t) {
  const cache = new SmartCache({ limitBytes: 10 })
  cache.set('a', 'aaaa') // 4 bytes
  cache.set('b', 'bbbb') // 4 bytes
  cache.set('c', 'cc') // 2 bytes
  t.is(cache.sizeBytes(), 10)

  t.is(cache.get('a'), 'aaaa') // a becomes most-recently-used, so b is now the LRU entry
  const { evicted } = cache.evictTo(6)
  t.alike(evicted, ['b'])
  t.absent(cache.has('b'))
  t.ok(cache.has('a'))
  t.ok(cache.has('c'))
  t.is(cache.sizeBytes(), 6)
  t.is(cache.get('nope'), undefined)
})

test('evictTo never evicts pinned keys', function (t) {
  const cache = new SmartCache({ limitBytes: 10 })
  cache.set('a', 'aaaa')
  cache.set('b', 'bbbb')
  cache.set('c', 'cc')
  cache.pin('a') // the LRU entry is pinned

  const { evicted } = cache.evictTo(4)
  t.alike(evicted, ['b', 'c'])
  t.ok(cache.has('a'), 'pinned LRU entry survives')
  t.is(cache.sizeBytes(), 4)

  const cache2 = new SmartCache({ limitBytes: 10 })
  cache2.set('a', 'aaaa')
  cache2.set('b', 'bbbb')
  const { evicted: evicted2 } = cache2.evictTo(4, { isPinned: (key) => key === 'a' })
  t.alike(evicted2, ['b'], 'the per-call isPinned predicate is respected too')
  t.ok(cache2.has('a'))

  const cache3 = new SmartCache({ limitBytes: 1 })
  cache3.set('x', 'xxxx')
  cache3.pin('x')
  const { evicted: evicted3 } = cache3.evictTo(1)
  t.alike(evicted3, [], 'nothing to evict when every entry is pinned')
  t.ok(cache3.has('x'))
})

test('set updates both value and recency of an existing key', function (t) {
  const cache = new SmartCache({ limitBytes: 8 })
  cache.set('a', '1111')
  cache.set('b', '2222')
  cache.get('a')
  cache.set('a', '33') // existing key: new value, and moved back to most-recently-used

  t.is(cache.get('a'), '33')
  t.is(cache.sizeBytes(), 6)

  const { evicted } = cache.evictTo(4) // the LRU entry is b, not the re-set a
  t.alike(evicted, ['b'])
  t.ok(cache.has('a'))
})

test('delete removes an entry and its bytes', function (t) {
  const cache = new SmartCache({ limitBytes: 100 })
  cache.set('a', '1234')
  t.ok(cache.delete('a'))
  t.absent(cache.has('a'))
  t.is(cache.sizeBytes(), 0)
  t.absent(cache.delete('a'), 'deleting a missing key is a no-op')
})

test('buffer values are sized by their byte length', function (t) {
  const cache = new SmartCache({ limitBytes: 64 })
  cache.set('blob', b4a.alloc(16))
  t.is(cache.sizeBytes(), 16)
  t.ok(b4a.isBuffer(cache.get('blob')))
  const { evicted } = cache.evictTo(8)
  t.alike(evicted, ['blob'])
  t.is(cache.sizeBytes(), 0)
})

test('evictTo defaults to the constructor limit', function (t) {
  const cache = new SmartCache({ limitBytes: 4 })
  cache.set('a', '1111')
  cache.set('b', '2222')
  const { evicted } = cache.evictTo()
  t.alike(evicted, ['a'])
  t.is(cache.sizeBytes(), 4)
  t.ok(cache.has('b'))
})

test('purgeDue fires at the 30-day trash boundary', function (t) {
  const deletedAt = 1700000000000
  t.absent(purgeDue(deletedAt, deletedAt + 29 * DAY))
  t.absent(purgeDue(deletedAt, deletedAt + 30 * DAY - 1), 'one ms short of 30 days is not due')
  t.ok(purgeDue(deletedAt, deletedAt + 30 * DAY))
  t.ok(purgeDue(deletedAt, deletedAt + 31 * DAY))
  t.absent(purgeDue(NaN, deletedAt + 40 * DAY), 'a missing deletedAt is never due')
})

test('purgeDue defaults now to Date.now()', function (t) {
  t.ok(purgeDue(Date.now() - 31 * DAY))
  t.absent(purgeDue(Date.now()))
})
