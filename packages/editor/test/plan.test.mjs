// Live-preview plan tests: the pure marker-hiding / link / task helpers
// (src/live-preview-plan.ts) run directly in Node, no DOM or CodeMirror.
//
//   node packages/editor/test/plan.test.mjs   -> prints PASS, exit 0

import assert from 'node:assert/strict'
import {
  highlightMarkers,
  hiddenSpans,
  isPreviewableImageUrl,
  linkAtOffset,
  selectionTouches,
  toggledTaskBox,
  wikilinkMarkers
} from '../src/live-preview-plan.ts'

// selectionTouches: inclusive at both ends.
assert.equal(selectionTouches([{ from: 5, to: 5 }], 0, 5), true)
assert.equal(selectionTouches([{ from: 5, to: 5 }], 5, 9), true)
assert.equal(selectionTouches([{ from: 4, to: 4 }], 5, 9), false)
assert.equal(selectionTouches([{ from: 10, to: 10 }], 5, 9), false)
assert.equal(
  selectionTouches(
    [
      { from: 0, to: 1 },
      { from: 7, to: 7 }
    ],
    5,
    9
  ),
  true
)
assert.equal(selectionTouches([{ from: 0, to: 20 }], 5, 9), true) // selection spans the construct

// hiddenSpans: `a **b** c` - construct 2..7, markers 2..4 and 5..7.
const strong = {
  from: 2,
  to: 7,
  markers: [
    { from: 2, to: 4 },
    { from: 5, to: 7 },
    { from: 6, to: 6 }
  ]
}
assert.deepEqual(hiddenSpans([strong], [{ from: 0, to: 0 }]), [
  { from: 2, to: 4 },
  { from: 5, to: 7 }
])
assert.deepEqual(hiddenSpans([strong], [{ from: 4, to: 4 }]), []) // caret inside -> raw
assert.deepEqual(hiddenSpans([strong], [{ from: 2, to: 2 }]), []) // caret at start -> raw
assert.deepEqual(hiddenSpans([strong], [{ from: 7, to: 7 }]), []) // caret at end -> raw
assert.deepEqual(hiddenSpans([strong], [{ from: 8, to: 8 }]), [
  { from: 2, to: 4 },
  { from: 5, to: 7 }
])
// A caret is never inside a hidden span (the invariant for replace decorations).
for (let pos = 0; pos <= 10; pos++) {
  for (const h of hiddenSpans([strong], [{ from: pos, to: pos }])) {
    assert.ok(!(pos >= h.from && pos <= h.to), `caret ${pos} inside hidden ${h.from}-${h.to}`)
  }
}

// wikilinkMarkers.
assert.deepEqual(wikilinkMarkers('[[Note]]', 10), [
  { from: 10, to: 12 },
  { from: 16, to: 18 }
])
assert.deepEqual(wikilinkMarkers('[[Note|Alias]]', 0), [
  { from: 0, to: 7 },
  { from: 12, to: 14 }
])
assert.deepEqual(wikilinkMarkers('![[img.png]]', 0), [
  { from: 0, to: 3 },
  { from: 10, to: 12 }
])
assert.deepEqual(wikilinkMarkers('[[Note|]]', 0), [
  { from: 0, to: 2 },
  { from: 6, to: 9 }
])
assert.deepEqual(wikilinkMarkers('[Note]', 0), [])
assert.deepEqual(wikilinkMarkers('[[]]', 0), [])

// highlightMarkers.
assert.deepEqual(highlightMarkers({ from: 3, to: 12 }), [
  { from: 3, to: 5 },
  { from: 10, to: 12 }
])
assert.deepEqual(highlightMarkers({ from: 0, to: 4 }), [])

// linkAtOffset.
const line = 'see [[Other Note|alias]] and [site](https://example.com/a) or https://bare.dev/x.'
assert.deepEqual(linkAtOffset(line, 10), { kind: 'wikilink', target: 'Other Note' })
assert.deepEqual(linkAtOffset(line, line.indexOf('site')), { kind: 'external', href: 'https://example.com/a' })
assert.deepEqual(linkAtOffset(line, line.indexOf('bare') + 2), { kind: 'external', href: 'https://bare.dev/x.' })
assert.equal(linkAtOffset(line, 1), null)
assert.deepEqual(linkAtOffset('![[pic.png]]', 5), { kind: 'wikilink', target: 'pic.png' })

// Task toggling.
assert.equal(toggledTaskBox('[ ]'), '[x]')
assert.equal(toggledTaskBox('[x]'), '[ ]')
assert.equal(toggledTaskBox('[X]'), '[ ]')
assert.equal(toggledTaskBox('abc'), null)

// Image URL gate.
assert.equal(isPreviewableImageUrl('https://a/b.png'), true)
assert.equal(isPreviewableImageUrl('data:image/png;base64,AAA'), true)
assert.equal(isPreviewableImageUrl('attachments/x.png'), false)
assert.equal(isPreviewableImageUrl('javascript:alert(1)'), false)
assert.equal(isPreviewableImageUrl('attachment:' + 'a'.repeat(64)), true)
assert.equal(isPreviewableImageUrl('attachment:' + 'a'.repeat(63)), false)

console.log('PASS live-preview-plan tests')
