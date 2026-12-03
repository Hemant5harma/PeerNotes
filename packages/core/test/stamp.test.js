const test = require('brittle')
const { compareStamp, wins, stampOf } = require('../lib/stamp')
const Clock = require('../lib/clock')

test('order by ts', function (t) {
  t.is(compareStamp({ ts: 1, writer: 'a', id: '1' }, { ts: 2, writer: 'a', id: '1' }), -1)
  t.is(compareStamp({ ts: 3, writer: 'a', id: '1' }, { ts: 2, writer: 'a', id: '1' }), 1)
})

test('tie → writer', function (t) {
  t.is(compareStamp({ ts: 1, writer: 'aa', id: '1' }, { ts: 1, writer: 'bb', id: '1' }), -1)
  t.is(compareStamp({ ts: 1, writer: 'cc', id: '1' }, { ts: 1, writer: 'bb', id: '1' }), 1)
})

test('tie → id', function (t) {
  t.is(compareStamp({ ts: 1, writer: 'aa', id: '11' }, { ts: 1, writer: 'aa', id: '22' }), -1)
  t.is(compareStamp({ ts: 1, writer: 'aa', id: '33' }, { ts: 1, writer: 'aa', id: '22' }), 1)
  t.is(compareStamp({ ts: 1, writer: 'aa', id: '11' }, { ts: 1, writer: 'aa', id: '11' }), 0)
})

test('wins(x, null)', function (t) {
  t.ok(wins({ ts: 1, writer: 'a', id: '1' }, null))
  t.absent(wins({ ts: 1, writer: 'a', id: '1' }, { ts: 2, writer: 'a', id: '1' }))
})

test('clock strictly increases with frozen Date.now', function (t) {
  const real = Date.now
  Date.now = () => 1000
  try {
    const c = new Clock(0)
    const a = c.next()
    const b = c.next()
    t.is(a, 1000)
    t.is(b, 1001)
  } finally {
    Date.now = real
  }
})

test('clock jumps past minTs', function (t) {
  const real = Date.now
  Date.now = () => 100
  try {
    const c = new Clock(0)
    t.is(c.next(500), 501)
    t.is(c.next(0), 502)
  } finally {
    Date.now = real
  }
})

test('stampOf uses ordering time with a nullish raw-time fallback', function (t) {
  const ev = { ts: 100, writer: 'aa', id: '11' }
  t.alike(stampOf(ev), { ts: 100, writer: 'aa', id: '11' })
  t.alike(stampOf({ ...ev, orderTs: 50 }), { ts: 50, writer: 'aa', id: '11' })
  t.is(stampOf({ ...ev, orderTs: 0 }).ts, 0)
  t.is(stampOf({ ...ev, orderTs: null }).ts, 100)
  t.is(ev.ts, 100)
})
