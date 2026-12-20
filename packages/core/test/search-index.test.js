const test = require('brittle')
const tmp = require('test-tmp')
const b4a = require('b4a')
const Y = require('yjs')
const SpacesCore = require('../lib/core')
const SearchIndex = require('../lib/search-index')
const createDispatcher = require('../lib/dispatcher')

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
    ['Projects', 'plan the work and track the roadmap\n#trip/holiday'],
    ['Travel', 'book flights to Cafe\u0301 Tokyo\r\n\r\nFirst **ferry** home\nTerminal']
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

  const mobile = createDispatcher(() => core, { mobile: true })
  const query = 'first fer'
  const [warm, basic] = await Promise.all([
    mobile.handle('search.build', { spaceId, warm: true }),
    mobile.handle('search.query', { spaceId, query })
  ])
  t.alike(warm, { ok: true, result: { count: 3 } })
  t.alike(basic, { ok: true, result: { noteIds: [ids[2]] } })
  const hit = await mobile.handle('notes.get', { spaceId, noteId: ids[2], query })
  t.is(hit.result.matchLine, 3)
  const wordsOnSeparateLines = await mobile.handle('notes.get', { spaceId, noteId: ids[2], query: 'ferry terminal' })
  t.ok([3, 4].includes(wordsOnSeparateLines.result.matchLine))
  const title = await mobile.handle('notes.get', { spaceId, noteId: ids[2], query: 'Travel' })
  t.absent(title.result.matchLine)
  const desktop = createDispatcher(() => core)
  const original = await desktop.handle('notes.get', { spaceId, noteId: ids[2], query })
  t.absent(original.result.matchLine)
  t.alike(await desktop.handle('search.query', { spaceId, query, details: true }), {
    ok: true,
    result: { noteIds: [ids[2]] }
  })

  const details = async (query) => {
    const { result } = await mobile.handle('search.query', { spaceId, query, details: true })
    return result.hits[0]
  }
  t.alike((await details('FIRST FER')).snippet, {
    text: 'First **ferry** home',
    ranges: [
      [0, 5],
      [8, 13]
    ],
    matchLine: 3
  })
  t.alike((await details('CAFÉ BOOK')).snippet, {
    text: 'book flights to Cafe\u0301 Tokyo',
    ranges: [
      [0, 4],
      [16, 21]
    ],
    matchLine: 1
  })
  t.alike((await details('terminal')).snippet, { text: 'Terminal', ranges: [[0, 8]], matchLine: 4 })
  t.is((await details('ferry terminal')).snippet.matchLine, 3)
  t.absent((await details('#trip/holiday')).snippet)
  t.absent((await details('holiday')).snippet)
  t.absent((await details('Travel')).snippet)
  t.is((await details('Travel')).folderId, folderId)
  await core.notePin({ spaceId, noteId: ids[2], pinned: true })
  t.is((await details('Travel')).pinned, true)
})
