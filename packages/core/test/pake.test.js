const test = require('brittle')
const b4a = require('b4a')
const pake = require('../lib/pake')

const sid = b4a.alloc(64, 7)

function run(codeA, sidA, codeB, sidB) {
  const a = pake.start(codeA, sidA, true)
  const b = pake.start(codeB, sidB, false)
  const fa = a.finish(b.share)
  const fb = b.finish(a.share)
  return { fa, fb }
}

test('pake: same code and sid confirm on both sides', (t) => {
  const { fa, fb } = run('12345678', sid, '12345678', sid)
  t.ok(fa.verify(fb.tag), 'initiator accepts responder tag')
  t.ok(fb.verify(fa.tag), 'responder accepts initiator tag')
  t.is(fa.tag.byteLength, 32)
})

test('pake: wrong code fails', (t) => {
  const { fa, fb } = run('12345678', sid, '12345679', sid)
  t.absent(fa.verify(fb.tag))
  t.absent(fb.verify(fa.tag))
})

test('pake: different sid fails', (t) => {
  const { fa, fb } = run('12345678', sid, '12345678', b4a.alloc(64, 8))
  t.absent(fa.verify(fb.tag))
  t.absent(fb.verify(fa.tag))
})

test('pake: shares are fresh per run', (t) => {
  const a = pake.start('12345678', sid, true)
  const b = pake.start('12345678', sid, true)
  t.absent(b4a.equals(a.share, b.share))
})

test('pake: tags are role separated (reflected own tag fails)', (t) => {
  const { fa, fb } = run('12345678', sid, '12345678', sid)
  t.absent(fa.verify(fa.tag), 'initiator rejects its own tag')
  t.absent(fb.verify(fb.tag), 'responder rejects its own tag')
})

test('pake: tags from another session fail', (t) => {
  const one = run('12345678', sid, '12345678', sid)
  const two = run('12345678', sid, '12345678', sid)
  t.absent(one.fa.verify(two.fb.tag), 'replayed tag from a different exchange')
})

test('pake: malformed tags are rejected without throwing', (t) => {
  const { fa } = run('12345678', sid, '12345678', sid)
  t.absent(fa.verify(null))
  t.absent(fa.verify('abc'))
  t.absent(fa.verify(b4a.alloc(31)))
  t.absent(fa.verify(b4a.alloc(33)))
  t.absent(fa.verify(b4a.alloc(32)))
})

test('pake: invalid peer shares are rejected', (t) => {
  const identity = b4a.alloc(32)
  identity[0] = 1
  // order-8 torsion point (valid curve point, outside the prime-order subgroup)
  const torsion = b4a.from('c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a', 'hex')
  const bad = [
    identity,
    b4a.alloc(32), // all zero
    b4a.alloc(32, 0xff), // non-canonical
    torsion,
    b4a.alloc(31), // wrong length
    b4a.alloc(33),
    null,
    '00'.repeat(32) // hex string instead of bytes
  ]
  for (const share of bad) {
    const p = pake.start('12345678', sid, true)
    t.exception(() => p.finish(share), /PAKE_BAD_SHARE/)
  }
})

test('pake: finish only once, start validates inputs', (t) => {
  const a = pake.start('12345678', sid, true)
  const b = pake.start('12345678', sid, false)
  a.finish(b.share)
  t.exception(() => a.finish(b.share), /PAKE_ALREADY_FINISHED/)
  t.exception.all(() => pake.start('', sid, true), /non-empty/)
  t.exception.all(() => pake.start('12345678', null, true), /sid is required/)
  t.exception.all(() => pake.start('12345678', b4a.alloc(0), true), /sid is required/)
})

test('pake: decodeShare is strict', (t) => {
  const ok = 'ab'.repeat(32)
  t.is(pake.decodeShare(ok).byteLength, 32)
  t.is(pake.decodeShare(ok.toUpperCase()), null)
  t.is(pake.decodeShare(ok + 'ab'), null)
  t.is(pake.decodeShare('zz'.repeat(32)), null)
  t.is(pake.decodeShare(5), null)
  const a = pake.start('12345678', sid, true)
  t.is(b4a.toString(pake.decodeShare(pake.encodeShare(a.share)), 'hex'), b4a.toString(a.share, 'hex'))
})
