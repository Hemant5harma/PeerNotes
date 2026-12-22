import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as Y from 'yjs'
import { applyAiEdit } from '../src/ai-edit.ts'
import { createBridge, createBridgeCore } from '../src/bridge.ts'

function note(initial) {
  const doc = new Y.Doc()
  const text = doc.getText('md')
  text.insert(0, initial)
  const undo = new Y.UndoManager(text)
  return { doc, text, undo, apply: (edit) => applyAiEdit(doc, text, undo, edit) }
}

test('an obsolete, invalid or unchanged range leaves the note and undo stack alone', () => {
  const { doc, text, undo, apply } = note('One\r\ntwo')
  try {
    assert.equal(apply({ from: 5, to: 8, expected: 'old', insert: 'new' }), false)
    assert.equal(apply({ from: -1, to: 8, expected: '', insert: 'new' }), false)
    assert.equal(apply({ from: 0, to: 900, expected: text.toString(), insert: 'new' }), false)
    assert.equal(apply({ from: 1.5, to: 8, expected: '', insert: 'new' }), false)
    assert.equal(apply({ from: 5, to: 8, expected: 'two', insert: 'two' }), true)
    assert.equal(text.toString(), 'One\r\ntwo')
    assert.equal(undo.undoStack.length, 0)
    assert.equal(apply({ from: 5, to: 8, expected: 'two', insert: 'three' }), true)
    assert.equal(text.toString(), 'One\r\nthree')
  } finally {
    doc.destroy()
  }
})

test('one AI undo step between typing edits preserves remote changes and relative positions', () => {
  const { doc, text, undo, apply } = note('first line\nleave this line alone\nlast line')
  const peer = new Y.Doc()
  const remote = 'remote'
  try {
    text.insert(0, '> ') // Typing before AI, inside its normal capture window.
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc), remote)
    const peerText = peer.getText('md')
    const before = text.toString()
    const cursor = Y.createRelativePositionFromTypeIndex(text, before.indexOf('this'))
    const localState = Y.encodeStateVector(doc)
    const peerState = Y.encodeStateVector(peer)
    peerText.insert(before.indexOf('alone'), 'especially ')
    const result = '> FIRST line\nleave this line alone\nLAST line'
    let updates = 0
    doc.on('update', (_update, origin) => {
      if (origin === null) updates++
    })
    assert.equal(apply({ from: 0, to: before.length, expected: before, insert: result }), true)
    assert.equal(updates, 1)
    assert.equal(text.toString(), result)

    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc, peerState), remote)
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, localState), remote)
    const merged = '> FIRST line\nleave this line especially alone\nLAST line'
    assert.equal(peerText.toString(), merged)
    assert.equal(text.toString(), merged)
    assert.equal(Y.createAbsolutePositionFromRelativePosition(cursor, doc).index, merged.indexOf('this'))
    text.insert(text.length, '!')
    assert.equal(undo.undoStack.length, 3)
    undo.undo()
    assert.equal(text.toString(), merged)
    undo.undo()
    assert.equal(text.toString(), '> first line\nleave this line especially alone\nlast line')
    undo.undo()
    assert.equal(text.toString(), 'first line\nleave this line especially alone\nlast line')
    undo.redo()
    undo.redo()
    assert.equal(text.toString(), merged)
  } finally {
    doc.destroy()
    peer.destroy()
  }
})

test('keeps distinct changes in long notes and preserves complete emoji', () => {
  const lines = Array.from({ length: 1500 }, (_, i) => 'Line ' + i)
  const before = ['😀', ...lines, '🦉'].join('\n')
  const after = ['😃', ...lines, '🦋'].join('\n')
  const { doc, text, undo, apply } = note(before)
  try {
    assert.equal(apply({ from: 1, to: 2, expected: before[1], insert: 'x' }), false)
    assert.equal(apply({ from: 0, to: 2, expected: '😀', insert: '\ud83d' }), false)
    const cursor = Y.createRelativePositionFromTypeIndex(text, before.indexOf('Line 900'))
    assert.equal(apply({ from: 0, to: before.length, expected: before, insert: after }), true)
    assert.equal(text.toString(), after)
    assert.equal(Y.createAbsolutePositionFromRelativePosition(cursor, doc).index, after.indexOf('Line 900'))
    undo.undo()
    assert.equal(text.toString(), before)
  } finally {
    doc.destroy()
  }
})

test('the mobile bridge replies with a snapshot and acknowledges checked edits', () => {
  const { doc, text, apply } = note('One two')
  let readOnly = false
  const replies = []
  const core = createBridgeCore({
    editor: {
      view: { contentDOM: {} },
      getYDoc: () => doc,
      getText: () => text.toString(),
      getSelection: () => ({ from: 4, to: 7, text: text.toString().slice(4, 7) }),
      setReadOnly(on) {
        readOnly = on
      },
      applyAiEdit: (edit) => !readOnly && apply(edit)
    },
    onLocalUpdate: () => {},
    postToHost: (message) => replies.push(message)
  })
  const bridge = createBridge({ onMessage: core.handle })
  const receive = (type, payload) => bridge.receive(JSON.stringify({ type, payload }))
  try {
    const edit = { from: 4, to: 7, expected: 'two', insert: 'six' }
    receive('getAiEditorState', { reqId: 1 })
    receive('command', { name: 'readonly:true' })
    receive('applyAiEdit', { reqId: 2, ...edit })
    receive('command', { name: 'readonly:false' })
    receive('applyAiEdit', { reqId: 3, ...edit })
    receive('applyAiEdit', { reqId: 4, ...edit })
    receive('applyAiEdit', { reqId: 5, from: 0, to: 0, insert: 'Oops' })
    assert.deepEqual(replies, [
      { type: 'aiEditorState', payload: { reqId: 1, text: 'One two', selection: { from: 4, to: 7, text: 'two' } } },
      { type: 'aiEditResult', payload: { reqId: 2, ok: false } },
      { type: 'aiEditResult', payload: { reqId: 3, ok: true } },
      { type: 'aiEditResult', payload: { reqId: 4, ok: false } },
      { type: 'aiEditResult', payload: { reqId: 5, ok: false } }
    ])
    assert.equal(text.toString(), 'One six')
    text.insert(text.length, '!')
    receive('applyAiEdit', { reqId: 6, from: 0, to: 7, expected: 'One six', insert: 'Edited', expectedLength: 7 })
    assert.deepEqual(replies.at(-1), { type: 'aiEditResult', payload: { reqId: 6, ok: false } })
    assert.equal(text.toString(), 'One six!')
  } finally {
    core.destroy()
    doc.destroy()
  }
})
