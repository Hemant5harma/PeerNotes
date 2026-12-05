const test = require('brittle')
const b4a = require('b4a')
const Y = require('yjs')
const { deflateSync } = require('fflate')
const SpacesCore = require('../lib/core')
const K = require('../lib/keys')
const reader = require('../lib/reader')
const { fakeView, newId } = require('./helpers')

function compressedRecord(update) {
  return { update: b4a.toString(deflateSync(update), 'base64'), z: true }
}

test('notes.get loads once and preserves the response for empty, compacted and legacy notes', async function (t) {
  const doc = new Y.Doc()
  t.teardown(() => doc.destroy())
  const text = doc.getText('md')
  text.insert(0, 'Hello 😀?')
  const initial = Y.encodeStateAsUpdate(doc)
  const vector = Y.encodeStateVector(doc)
  text.delete(text.length - 1, 1)
  text.insert(text.length, '!')

  for (const format of ['empty', 'compacted', 'legacy']) {
    const view = fakeView()
    const spaceId = newId()
    const noteId = newId()
    const note = { noteId, name: format, deleted: false }
    const snapshotKey = K.ys(noteId)
    await view.put(K.note(noteId), note)
    if (format === 'compacted') await view.put(snapshotKey, compressedRecord(Y.encodeStateAsUpdate(doc)))
    if (format === 'legacy') {
      await view.put(K.yu(noteId, 'a'), compressedRecord(Y.encodeStateAsUpdate(doc, vector)))
      await view.put(K.yu(noteId, 'b'), { update: b4a.toString(initial, 'base64') })
    }

    const body = await reader.getNoteText(view, noteId)
    const ydoc = await reader.getNoteYdoc(view, noteId)
    let snapshotReads = 0
    let legacyScans = 0
    const countedView = {
      get(key) {
        if (key === snapshotKey) snapshotReads++
        return view.get(key)
      },
      createReadStream(range) {
        legacyScans++
        return view.createReadStream(range)
      }
    }
    const core = Object.create(SpacesCore.prototype)
    core.spaces = new Map([[spaceId, { view: countedView }]])

    const result = await core.noteGet({ spaceId, noteId })
    t.alike(result, { ...note, excerpt: '', body, ydoc }, format + ' response matches the two-read path')
    t.is(result.body, format === 'empty' ? '' : 'Hello 😀!', format + ' returns the expected Markdown')
    t.is(snapshotReads, 1, format + ' checks for a snapshot once')
    t.is(legacyScans, format === 'compacted' ? 0 : 1, format + ' scans legacy records only when needed')
  }
})
