// Pure image-size helpers (src/image-size.ts) run directly in Node.

import assert from 'node:assert/strict'
import { clamp, formatImageAlt, parseImageAlt } from '../src/image-size.ts'

// --- parse ------------------------------------------------------------------
assert.deepEqual(parseImageAlt('photo'), { text: 'photo', size: null })
assert.deepEqual(parseImageAlt('photo|320'), { text: 'photo', size: { width: 320 } })
assert.deepEqual(parseImageAlt('photo|320x180'), { text: 'photo', size: { width: 320, height: 180 } })

// Non-size pipes are kept whole, including the pipe.
assert.deepEqual(parseImageAlt('a|b'), { text: 'a|b', size: null })
assert.deepEqual(parseImageAlt('photo|large'), { text: 'photo|large', size: null })

// Out of range values are ignored.
assert.deepEqual(parseImageAlt('photo|0'), { text: 'photo|0', size: null })
assert.deepEqual(parseImageAlt('photo|99999'), { text: 'photo|99999', size: null })
assert.deepEqual(parseImageAlt('photo|320x0'), { text: 'photo|320x0', size: null })
assert.deepEqual(parseImageAlt('photo|320x99999'), { text: 'photo|320x99999', size: null })

// A non-size pipe followed by a valid suffix: suffix is parsed, the pipe text stays.
assert.deepEqual(parseImageAlt('a|b|320'), { text: 'a|b', size: { width: 320 } })
assert.deepEqual(parseImageAlt('a|b|320x180'), { text: 'a|b', size: { width: 320, height: 180 } })

// Empty text still works.
assert.deepEqual(parseImageAlt('|320'), { text: '', size: { width: 320 } })

// --- format / reset ---------------------------------------------------------
assert.equal(formatImageAlt('photo', { width: 320 }), 'photo|320')
assert.equal(formatImageAlt('photo', { width: 320, height: 180 }), 'photo|320x180')
assert.equal(formatImageAlt('photo|640', null), 'photo')
assert.equal(formatImageAlt('photo|640x480', null), 'photo')
assert.equal(formatImageAlt('a|b', null), 'a|b', 'reset leaves non-size pipe intact')
assert.equal(formatImageAlt('a|b|320', null), 'a|b', 'reset strips only the valid suffix')

// Appending a size to alts with a non-size pipe keeps the pipe text.
assert.equal(formatImageAlt('a|b', { width: 320 }), 'a|b|320')
assert.equal(formatImageAlt('a|b|640', { width: 320 }), 'a|b|320')

// --- round-trip -------------------------------------------------------------
const roundTrip = (alt, size) => {
  const formatted = formatImageAlt(alt, size)
  const reparsed = parseImageAlt(formatted)
  assert.equal(reparsed.text, alt, `round-trip text for ${JSON.stringify(alt)}`)
  assert.deepEqual(reparsed.size, size, `round-trip size for ${JSON.stringify(size)}`)
}
roundTrip('photo', { width: 320 })
roundTrip('photo', { width: 320, height: 180 })
roundTrip('a|b', { width: 320 })

// --- clamp ------------------------------------------------------------------
assert.equal(clamp(5, 0, 10), 5)
assert.equal(clamp(-5, 0, 10), 0)
assert.equal(clamp(15, 0, 10), 10)
assert.equal(clamp(32, 32, 1000), 32)

console.log('PASS image-size.test.mjs')
