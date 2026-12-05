// IPC NDJSON decoder (src/ndjson.ts, the typed copy of packages/core/lib/ndjson.js):
// lines split across many chunks decode correctly, and a big reply arriving in
// many chunks is concatenated once instead of once per chunk (audit 0.1.1).
import assert from 'node:assert/strict'
import b4a from 'b4a'
import { createDecoder, encode } from '../src/ndjson.ts'

{
  const msgs = []
  const push = createDecoder((m) => msgs.push(m))
  const want = [{ a: 'x'.repeat(1000) }, { b: 2 }, { c: '你好🎉'.repeat(50) }, { d: 4 }]
  const all = b4a.concat([...want.map(encode), b4a.from('\n\nnot-json\n')])
  for (let i = 0; i < all.length; i += 7) push(all.subarray(i, i + 7))
  assert.deepEqual(msgs, want)
}

// A throwing onMessage keeps the rest of the chunk for the next push (unchanged behaviour).
{
  const msgs = []
  const push = createDecoder((m) => {
    if (m.boom) throw new Error('boom')
    msgs.push(m)
  })
  assert.throws(() => push(b4a.from('{"boom":true}\n{"a":1}\n{"b"')))
  push(b4a.from(':2}\n'))
  assert.deepEqual(msgs, [{ a: 1 }, { b: 2 }])
}

// 13 MB line in 64 KB chunks: the old decoder copied the growing buffer on every push.
{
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
  console.log(`ndjson.test: 13 MB line decoded in ${Date.now() - started} ms, ${copied} bytes concatenated`)
  assert.equal(msgs.length, 1)
  assert.equal(msgs[0].data.length, 13 * 1024 * 1024)
  assert.ok(copied <= 2 * line.length, `concatenated ${copied} bytes for a ${line.length}-byte line`)
}

console.log('ndjson.test: ok')
