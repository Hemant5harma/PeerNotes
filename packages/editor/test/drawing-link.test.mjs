import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as Y from 'yjs'
import { EditorState } from '@codemirror/state'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { createBridgeCore } from '../src/bridge.ts'
import { drawingAnchor, drawingLinkChange, drawingRange } from '../src/drawing-link.ts'

const before = 'a'.repeat(64)
const after = 'b'.repeat(64)
const image = '![Drawing](attachment:' + before + ')'

test('the tapped occurrence moves with concurrent edits and never selects another copy', () => {
  const doc = new Y.Doc()
  const text = doc.getText('md')
  try {
    text.insert(0, image + '\n\n' + image)
    const tapped = image.length + 2
    const anchor = drawingAnchor(text, { from: tapped, to: tapped + image.length })
    text.insert(0, 'New text\n')
    const start = tapped + 'New text\n'.length
    const moved = drawingRange(text, anchor)
    assert.deepEqual(moved, { from: start, to: start + image.length })
    const link = drawingLinkChange(moved, image, before, after, 0, false)
    assert.equal(link.from, start + '![Drawing](attachment:'.length)
    assert.equal(link.insert, after)
    text.delete(start, image.length)
    assert.equal(drawingRange(text, anchor), null)
    assert.equal(drawingRange(text, '{"item": "<script>"}'), null)
    assert.equal(drawingRange(text, 'x'.repeat(1025)), null)
    assert.equal(text.toString(), 'New text\n' + image + '\n\n')
    const fallback = drawingLinkChange(null, '', before, after, text.length, false)
    assert.equal(fallback.from, text.length)
    assert.equal(fallback.to, text.length)
    assert.equal(fallback.insert, '\n\n![Drawing](attachment:' + after + ')\n')
    assert.equal(drawingLinkChange(null, '', before, ')<script>', 0, true), null)
  } finally {
    doc.destroy()
  }
})

test('the editor saves at the captured image or inserts a fresh image and reports the fallback', () => {
  const doc = new Y.Doc()
  const text = doc.getText('md')
  const original = image + '\n\n' + image
  text.insert(0, original)
  const extensions = [markdown({ base: markdownLanguage })]
  const view = {
    state: EditorState.create({ doc: original, extensions }),
    dispatch(spec) {
      this.state = this.state.update(spec).state
      doc.transact(() => {
        const { from, to, insert } = spec.changes
        text.delete(from, to - from)
        text.insert(from, insert)
      })
    }
  }
  const replies = []
  const controller = createBridgeCore({
    editor: { view, getYDoc: () => doc },
    onLocalDelta() {},
    postToHost(message) {
      if (message.type === 'drawingReply') replies.push(message.payload.value)
    }
  })
  function command(name, arg) {
    controller.handle({ type: 'command', payload: { name, arg: JSON.stringify(arg), reqId: 1 } })
    return replies.pop()
  }
  try {
    const target = command('drawingAnchor', { hash: before, pos: image.length + 2 })
    assert.ok(target.anchor)
    const result = command('drawingSave', { hash: after, target })
    assert.equal(result.fallback, false)
    assert.equal(text.toString(), image + '\n\n' + image.replace(before, after))
    const source = text.toString()
    view.state = EditorState.create({ doc: source, extensions: [...extensions, EditorState.readOnly.of(true)] })
    assert.equal(command('drawingSave', { hash: before }), undefined)
    assert.equal(text.toString(), source)
    text.delete(image.length + 2, image.length)
    view.state = EditorState.create({ doc: text.toString(), extensions })
    const fallback = command('drawingSave', { hash: after, target })
    assert.equal(fallback.fallback, true)
    assert.ok(text.toString().includes(image))
    assert.ok(text.toString().includes(image.replace(before, after)))
  } finally {
    controller.destroy()
    doc.destroy()
  }
})
