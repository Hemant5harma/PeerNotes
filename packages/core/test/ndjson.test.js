const test = require('brittle')
const b4a = require('b4a')
const { createDecoder, encode } = require('../lib/ndjson')

test('message split across chunks', function (t) {
  const msgs = []
  const push = createDecoder((m) => msgs.push(m))
  const full = encode({ a: 1 })
  push(full.subarray(0, 3))
  push(full.subarray(3))
  t.alike(msgs, [{ a: 1 }])
})

test('two messages in one chunk', function (t) {
  const msgs = []
  const push = createDecoder((m) => msgs.push(m))
  push(b4a.concat([encode({ a: 1 }), encode({ b: 2 })]))
  t.alike(msgs, [{ a: 1 }, { b: 2 }])
})

test('multi-byte UTF-8 split mid-character', function (t) {
  const msgs = []
  const push = createDecoder((m) => msgs.push(m))
  const line = JSON.stringify({ t: '你好🎉' }) + '\n'
  const buf = b4a.from(line)
  // split inside a multi-byte sequence
  push(buf.subarray(0, 8))
  push(buf.subarray(8))
  t.is(msgs.length, 1)
  t.is(msgs[0].t, '你好🎉')
})

test('garbage line skipped', function (t) {
  const msgs = []
  const push = createDecoder((m) => msgs.push(m))
  push(b4a.from('not-json\n{"ok":true}\n'))
  t.alike(msgs, [{ ok: true }])
})

test('lines split across many chunks, mixed with whole lines', function (t) {
  const msgs = []
  const push = createDecoder((m) => msgs.push(m))
  const want = [{ a: 'x'.repeat(1000) }, { b: 2 }, { c: '你好🎉'.repeat(50) }, { d: 4 }]
  const all = b4a.concat([...want.map(encode), b4a.from('\n\nnot-json\n')])
  for (let i = 0; i < all.length; i += 7) push(all.subarray(i, i + 7))
  t.alike(msgs, want)
  push(b4a.from('{"tail":'))
  push(b4a.from('true}\n'))
  t.alike(msgs[msgs.length - 1], { tail: true })
})

test('a 13 MB line in 64 KB chunks is not re-copied per chunk', function (t) {
  const line = encode({ data: 'x'.repeat(13 * 1024 * 1024) })
  const msgs = []
  const push = createDecoder((m) => msgs.push(m))
  const concat = b4a.concat
  let copied = 0
  b4a.concat = (bufs, len) => {
    for (const b of bufs) copied += b.byteLength
    return concat(bufs, len)
  }
  const started = Date.now()
  try {
    for (let i = 0; i < line.length; i += 64 * 1024) push(line.subarray(i, i + 64 * 1024))
  } finally {
    b4a.concat = concat
  }
  t.comment(`decoded in ${Date.now() - started} ms, ${copied} bytes concatenated`)
  t.is(msgs.length, 1)
  t.is(msgs[0].data.length, 13 * 1024 * 1024)
  // the old decoder copied the growing buffer on every push
  t.ok(copied <= 2 * line.length, 'bytes concatenated stay linear in the line size')
})

test('a throwing onMessage keeps the rest of the chunk for the next push', function (t) {
  const msgs = []
  const push = createDecoder((m) => {
    if (m.boom) throw new Error('boom')
    msgs.push(m)
  })
  t.exception(() => push(b4a.from('{"boom":true}\n{"a":1}\n{"b"')))
  push(b4a.from(':2}\n'))
  t.alike(msgs, [{ a: 1 }, { b: 2 }])
})
