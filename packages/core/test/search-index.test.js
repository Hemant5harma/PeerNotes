const test = require('brittle')
const tmp = require('test-tmp')
const b4a = require('b4a')
const Y = require('yjs')
const SpacesCore = require('../lib/core')
const SearchIndex = require('../lib/search-index')

function yjs(text) {
  const doc = new Y.Doc()
  doc.getText('md').insert(0, text)
  return b4a.toString(Y.encodeStateAsUpdate(doc), 'base64')
}

test('search index: build from space, full-text search', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())

  const personal = await core.ensurePersonalSpace({ seed: false })
  const spaceId = personal.id
  const { folderId } = await core.folderCreate({ spaceId, name: 'F', order: 'a0' })

  const docs = [
    ['Welcome', 'welcome to PeerNotes'],
    ['Projects', 'plan the work and track the roadmap'],
    ['Travel', 'book flights to Tokyo']
  ]
  const ids = []
  for (const [name, body] of docs) {
    const { noteId } = await core.noteCreate({ spaceId, folderId, name, order: 'a0', update: yjs(body) })
    ids.push(noteId)
  }

  const idx = new SearchIndex()
  await idx.build(personal.view)
  t.is(idx.count, 3)

  t.alike(idx.search('flights'), [ids[2]])
  t.alike(idx.search('work'), [ids[1]])
  // a term in the title
  t.alike(idx.search('Travel'), [ids[2]])
  t.alike(idx.search('nonexistent'), [])
})
