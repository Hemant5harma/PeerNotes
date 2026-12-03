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
