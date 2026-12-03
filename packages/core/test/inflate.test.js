const test = require('brittle')
const { deflateSync } = require('fflate/browser')
const { inflateCapped } = require('../lib/inflate')

test('inflateCapped: round-trip under the cap', function (t) {
  const src = new Uint8Array(100000)
  for (let i = 0; i < src.length; i++) src[i] = (i * 7) % 251
  const out = inflateCapped(deflateSync(src), 1024 * 1024)
  t.alike(out, src)
  t.alike(inflateCapped(deflateSync(new Uint8Array(0)), 10), new Uint8Array(0), 'empty payload')
  t.is(inflateCapped(deflateSync(src), src.length).length, src.length, 'exactly at the cap is allowed')
})

test('inflateCapped: bomb throws NOTE_TOO_LARGE without huge allocation', function (t) {
  const bomb = deflateSync(new Uint8Array(64 * 1024 * 1024))
  t.ok(bomb.length < 262144, 'bomb fits the 256 KiB compressed limit')
  if (global.gc) global.gc()
  const before = process.memoryUsage().rss
  let err = null
  try {
    inflateCapped(bomb, 8 * 1024 * 1024)
  } catch (e) {
    err = e
  }
  const grew = process.memoryUsage().rss - before
  t.ok(err, 'threw')
  t.is(err && err.code, 'NOTE_TOO_LARGE')
  t.ok(grew < 64 * 1024 * 1024, 'RSS grew ' + Math.round(grew / 1048576) + ' MiB (< 64)')
})

test('inflateCapped: corrupt input is not NOTE_TOO_LARGE', function (t) {
  let err = null
  try {
    inflateCapped(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), 1024)
  } catch (e) {
    err = e
  }
  t.ok(err, 'threw')
  t.not(err && err.code, 'NOTE_TOO_LARGE')
})
