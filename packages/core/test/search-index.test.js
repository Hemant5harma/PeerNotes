const test = require('brittle')
const tmp = require('test-tmp')
const b4a = require('b4a')
const Y = require('yjs')
const SpacesCore = require('../lib/core')
const SearchIndex = require('../lib/search-index')
const createDispatcher = require('../lib/dispatcher')
const Flex = require('flexsearch')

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

test('search index: finds and ranks like FlexSearch with the forward tokenizer', function (t) {
  let seed = 7
  const random = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return Math.floor((seed / 2147483648) * n)
  }
  const words =
    "holiday holland plan planning planet Café cafe naïve Über 日本語 日本 नमस्ते नम a I b2b 2024 12345678 3.14 hello-world foo_bar #trip/holiday mail@x.com happy hapy book books ß ﬁne x xx don't"
  const pool = words.split(' ')
  const pick = () => pool[random(pool.length)]
  let matches = 0
  for (let round = 0; round < 12; round++) {
    // Without its cache FlexSearch folds words the same way every time.
    const flex = new Flex.Index({ tokenize: 'forward', encoder: new Flex.Encoder({ cache: false }) })
    const index = new SearchIndex.WordIndex()
    const docs = new Map()
    const total = round % 4 ? 30 : 250 // 250: more matches than the result limit
    for (let doc = 0; doc < total; doc++) {
      const text = Array.from({ length: random(round % 3 ? 14 : 120) }, pick).join(round % 2 ? ' ' : '\n')
      flex.add(doc, text)
      index.add(doc, text)
      docs.set(doc, true)
    }
    for (let doc = 0; doc < total; doc += 7) {
      flex.remove(doc)
      docs.delete(doc)
    }
    if (round % 2) index.prune(docs)
    for (let i = 0; i < 40; i++) {
      const query = Array.from({ length: 1 + random(3) }, () => pick().slice(0, 1 + random(9))).join(' ')
      const expected = flex.search(query)
      if (expected.length) matches++
      const found = index.search(query, docs)
      if (JSON.stringify(found) !== JSON.stringify(expected)) t.alike(found, expected, JSON.stringify(query))
    }
  }
  t.ok(matches > 300, 'the queries found notes')
})

test('search index: edits, renames and deletes replace old words, and old entries are cleaned out', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const { id: spaceId, view } = await core.ensurePersonalSpace({ seed: false })
  const { folderId } = await core.folderCreate({ spaceId, name: 'F' })
  const { noteId } = await core.noteCreateText({ spaceId, folderId, name: 'Draft', text: 'original wording' })
  const { noteId: other } = await core.noteCreateText({ spaceId, folderId, name: 'Other', text: 'original too' })
  const idx = new SearchIndex()
  await idx.build(view)
  t.alike(idx.search('orig').sort(), [noteId, other].sort())

  for (let i = 0; i < 6; i++) {
    await core.noteUpdateText({ spaceId, noteId, text: 'revision' + String.fromCharCode(97 + i) })
    await idx.refresh(view)
  }
  t.alike(idx.search('original'), [other])
  t.alike(idx.search('revisiona'), [])
  t.alike(idx.search('revisionf'), [noteId])
  t.absent(idx.bodies.words.has('wording'), 'replaced text does not pile up')

  await core.noteRename({ spaceId, noteId, name: 'Final' })
  await core.noteDelete({ spaceId, noteId: other })
  await idx.refresh(view)
  t.alike(idx.search('draft'), [])
  t.alike(idx.search('final'), [noteId])
  t.alike(idx.search('original'), [])
  t.is(idx.count, 1)
})
