// Image paste/drop helper tests (no DOM required).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EditorState, StateEffect } from '@codemirror/state'
import {
  clampPos,
  extractImageFiles,
  handlePastedFiles,
  imagePasteAndDrop,
  pendingStatuses,
  imageAlt,
  pendingPlaceholder,
  replacePendingWithAttachment,
  scalePlan,
  UPLOAD_ERROR_TEXT,
  UPLOAD_OVERSIZED_TEXT
} from '../src/paste.ts'

// --- scalePlan -----------------------------------------------------------

// keepOriginal forces a copy regardless of dimensions or mime.
const keepPlan = scalePlan(4000, 3000, 'image/png', true)
assert.equal(keepPlan.action, 'copy')
assert.equal(keepPlan.targetWidth, 4000)
assert.equal(keepPlan.targetHeight, 3000)
assert.equal(keepPlan.targetMime, 'image/jpeg')

// GIF is always kept original.
const gifPlan = scalePlan(4000, 3000, 'image/gif', false)
assert.equal(gifPlan.action, 'copy')
assert.equal(gifPlan.targetMime, 'image/jpeg')

// Small images are kept original.
const smallPng = scalePlan(2560, 1440, 'image/png', false)
assert.equal(smallPng.action, 'copy')
assert.equal(smallPng.targetWidth, 2560)
assert.equal(smallPng.targetHeight, 1440)
assert.equal(smallPng.targetMime, 'image/jpeg')

// Large PNG/JPEG are scaled to 2560 on the long side and encoded as JPEG.
const largePng = scalePlan(4000, 3000, 'image/png', false)
assert.equal(largePng.action, 'scale')
assert.equal(largePng.targetWidth, 2560)
assert.equal(largePng.targetHeight, 1920)
assert.equal(largePng.targetMime, 'image/jpeg')

const largeJpeg = scalePlan(3000, 4000, 'image/jpeg', false)
assert.equal(largeJpeg.action, 'scale')
assert.equal(largeJpeg.targetWidth, 1920)
assert.equal(largeJpeg.targetHeight, 2560)
assert.equal(largeJpeg.targetMime, 'image/jpeg')

// Large WebP is scaled and kept as WebP.
const largeWebp = scalePlan(4000, 3000, 'image/webp', false)
assert.equal(largeWebp.action, 'scale')
assert.equal(largeWebp.targetMime, 'image/webp')

// Aspect ratio is preserved.
const wide = scalePlan(5000, 1000, 'image/png', false)
assert.equal(wide.targetWidth, 2560)
assert.equal(wide.targetHeight, 512)

// --- Placeholder text and uuid-swap logic --------------------------------

const uuid = '11111111-2222-3333-4444-555555555555'
const placeholder = pendingPlaceholder(uuid)
assert.equal(placeholder, '![Uploading…](pending:11111111-2222-3333-4444-555555555555)')

const doc = `Before\n${placeholder}\nAfter`
const hash = 'a'.repeat(64)
const fileName = 'my photo.png'
const changes = replacePendingWithAttachment(doc, uuid, hash, fileName)
assert.equal(changes.length, 1)
assert.equal(changes[0].from, doc.indexOf(placeholder))
assert.equal(changes[0].to, changes[0].from + placeholder.length)
assert.equal(changes[0].insert, `![my photo](attachment:${hash})`)

// Swap finds the placeholder even when it has moved/changed context.
const moved = `![Uploading…](pending:other)\n${placeholder}\n![Uploading…](pending:other)`
const movedChanges = replacePendingWithAttachment(moved, uuid, hash, fileName)
assert.equal(movedChanges.length, 1)
assert.equal(movedChanges[0].insert, `![my photo](attachment:${hash})`)
assert.ok(movedChanges[0].from > 0)

// No matches returns empty changes.
const none = replacePendingWithAttachment('plain text', uuid, hash, fileName)
assert.deepEqual(none, [])

// Alt text strips the extension, escapes closing brackets and falls back.
assert.equal(imageAlt('sunset.jpg'), 'sunset')
assert.equal(imageAlt('image[1].png'), 'image1')
assert.equal(imageAlt(''), 'Image')
assert.equal(imageAlt('.png'), 'Image')

// --- Failure chip text ---------------------------------------------------

assert.equal(UPLOAD_ERROR_TEXT, "Couldn't add image · Try again")
assert.equal(UPLOAD_OVERSIZED_TEXT, 'Image too large (max 25 MB)')

// --- 10-image cap ---------------------------------------------------------

const makeFile = (type) => ({ type, name: `f.${type.split('/')[1]}` })
const images = Array.from({ length: 12 }, (_, i) => makeFile(i % 2 === 0 ? 'image/png' : 'image/jpeg'))
const extracted = extractImageFiles({ files: images })
assert.equal(extracted.length, 10, 'image extraction caps at 10 files')
assert.equal(extracted[0].type, 'image/png')
assert.equal(extracted[9].type, 'image/jpeg')

const mixed = [{ type: 'text/plain' }, { type: 'image/png' }, { type: 'image/webp' }, { type: 'application/json' }]
const filtered = extractImageFiles({ files: mixed })
assert.equal(filtered.length, 2)
assert.deepEqual(
  filtered.map((f) => f.type),
  ['image/png', 'image/webp']
)

// --- clampPos ---------------------------------------------------------------

assert.equal(clampPos(5, 10), 5)
assert.equal(clampPos(-3, 10), 0)
assert.equal(clampPos(99, 10), 10)
assert.equal(clampPos(10, 10), 10)
assert.equal(clampPos(Number.NaN, 10), 0)
assert.equal(clampPos(3, 0), 0)

// --- failing decode + stale position -------------------------------------------

function fakeView(text, options = {}) {
  const extensions = imagePasteAndDrop(options)
  const view = {
    handlers: extensions.find((extension) => extension.domEventHandlers)?.domEventHandlers,
    state: EditorState.create({ doc: text, extensions }),
    dispatch(spec) {
      view.state = view.state.update(spec).state
    }
  }
  return view
}

const unhandled = []
const onUnhandled = (e) => unhandled.push(e)
process.on('unhandledRejection', onUnhandled)

const badView = fakeView('hello')
const badFile = new File([new Uint8Array([1, 2, 3])], 'broken.png', { type: 'image/png' })
await handlePastedFiles(badView, [badFile], 9999, async () => {
  throw new Error('decode failed')
})
await new Promise((r) => setTimeout(r, 10))
assert.deepEqual(unhandled, [], 'no unhandled rejection on decode failure')
const statuses = [...pendingStatuses(badView.state).values()]
assert.deepEqual(statuses, ['error'], 'failed decode leaves an error-status chip')
assert.ok(badView.state.doc.toString().startsWith('hello'), 'stale position clamped to doc end')
assert.ok(badView.state.doc.toString().includes('pending:'), 'placeholder carries the failure chip')

// Successful conversion with a negative stale position does not throw.
const okView = fakeView('abc')
await handlePastedFiles(okView, [badFile], -5, async () => ({
  name: 'a.png',
  mime: 'image/png',
  base64: 'AAAA',
  width: 1,
  height: 1
}))
assert.equal([...pendingStatuses(okView.state).values()][0], 'uploading')
process.off('unhandledRejection', onUnhandled)

test('dropping a file stores it and inserts its link at the mapped drop position', async () => {
  const file = new File(['PDF'], 'report.pdf', { type: 'application/pdf' })
  let finish
  const view = fakeView('before after', {
    onInsertAttachment: (received) => {
      assert.equal(received, file)
      return new Promise((resolve) => {
        finish = resolve
      })
    }
  })
  view.posAtCoords = () => 7
  const dataTransfer = { types: ['Files'], files: [file], items: [] }
  const over = Object.assign(new Event('dragover', { cancelable: true }), { dataTransfer })
  view.handlers.dragover?.(over, view)
  assert.equal(over.defaultPrevented, true)
  assert.equal(dataTransfer.dropEffect, 'copy')
  const drop = Object.assign(new Event('drop', { cancelable: true }), { dataTransfer })
  assert.equal(view.handlers.drop(drop, view), true)
  assert.equal(drop.defaultPrevented, true)
  view.dispatch({ changes: { from: 0, insert: 'New ' }, selection: { anchor: 0 } })
  finish(hash)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(view.state.doc.toString(), 'New before [report.pdf](attachment:' + hash + ')after')
  assert.equal(view.state.selection.main.head, 0)
})

test('pasting an untyped file inserts an attachment and read-only notes reject it', async () => {
  const file = new File(['archive'], 'archive.zip')
  const files = []
  const view = fakeView('', {
    onInsertAttachment: async (received) => {
      files.push(received)
      return hash
    }
  })
  const paste = () =>
    Object.assign(new Event('paste', { cancelable: true }), {
      clipboardData: { files: [], items: [{ kind: 'file', type: '', getAsFile: () => file }] }
    })
  assert.equal(view.handlers.paste(paste(), view), true)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(view.state.doc.toString(), '[archive.zip](attachment:' + hash + ')')
  view.dispatch({ effects: StateEffect.appendConfig.of(EditorState.readOnly.of(true)) })
  view.handlers.paste(paste(), view)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(files, [file])
})

console.log('PASS paste.test.mjs')
