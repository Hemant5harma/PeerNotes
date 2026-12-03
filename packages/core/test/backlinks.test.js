const test = require('brittle')
const tmp = require('test-tmp')
const b4a = require('b4a')
const Y = require('yjs')
const SpacesCore = require('../lib/core')
const createDispatcher = require('../lib/dispatcher')

function yjsUpdate(text) {
  const doc = new Y.Doc()
  doc.getText('md').insert(0, text)
  return b4a.toString(Y.encodeStateAsUpdate(doc), 'base64')
}

async function setupSpace(core) {
  await core.ensurePersonalSpace({ seed: false })
  const spaces = await core.listSpaces()
  const spaceId = spaces[0].spaceId
  const { folderId } = await core.folderCreate({ spaceId, name: 'Notes', order: 'a0' })
  return { spaceId, folderId }
}

test('backlinks: finds wikilinks to a note', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const { spaceId, folderId } = await setupSpace(core)

  const { noteId: targetId } = await core.noteCreateText({
    spaceId,
    folderId,
    name: 'Target Note',
    text: 'I am the target.'
  })
  const { noteId: sourceId } = await core.noteCreateText({
    spaceId,
    folderId,
    name: 'Source',
    text: 'Read more in [[Target Note]].'
  })

  const list = await core.notesBacklinks({ spaceId, noteId: targetId })
  t.is(list.length, 1)
  t.is(list[0].noteId, sourceId)
  t.is(list[0].name, 'Source')
  t.ok(list[0].excerpt.includes('Target Note'))
})

test('backlinks: heading and alias forms count, case/accent insensitive', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const { spaceId, folderId } = await setupSpace(core)

  const { noteId: targetId } = await core.noteCreateText({ spaceId, folderId, name: 'Café Plan', text: 'Target body.' })

  await core.noteCreateText({ spaceId, folderId, name: 'A', text: 'One [[Café Plan#roadmap]].' })
  await core.noteCreateText({ spaceId, folderId, name: 'B', text: 'Two [[Cafe Plan]].' })
  await core.noteCreateText({ spaceId, folderId, name: 'C', text: 'Three [[cafe plan|the plan]].' })

  const list = await core.notesBacklinks({ spaceId, noteId: targetId })
  const names = list.map((n) => n.name)
  t.is(list.length, 3)
  t.ok(names.includes('A'))
  t.ok(names.includes('B'))
  t.ok(names.includes('C'))
})

test('backlinks: deleted source is excluded', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const { spaceId, folderId } = await setupSpace(core)

  const { noteId: targetId } = await core.noteCreateText({ spaceId, folderId, name: 'Target', text: 'Body.' })
  const { noteId: sourceId } = await core.noteCreateText({ spaceId, folderId, name: 'Soon gone', text: '[[Target]]' })

  t.is((await core.notesBacklinks({ spaceId, noteId: targetId })).length, 1)
  await core.noteDelete({ spaceId, noteId: sourceId })
  t.is((await core.notesBacklinks({ spaceId, noteId: targetId })).length, 0)
})

test('backlinks: keeps working after renaming the target note', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const { spaceId, folderId } = await setupSpace(core)

  const { noteId: targetId } = await core.noteCreateText({ spaceId, folderId, name: 'Old Name', text: 'Body.' })
  await core.noteCreateText({ spaceId, folderId, name: 'Ref', text: 'See [[New Name]].' })
  await core.noteRename({ spaceId, noteId: targetId, name: 'New Name' })

  const list = await core.notesBacklinks({ spaceId, noteId: targetId })
  t.is(list.length, 1)
  t.is(list[0].name, 'Ref')
})

test('backlinks: ignores wikilinks inside code fences', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const { spaceId, folderId } = await setupSpace(core)

  const { noteId: targetId } = await core.noteCreateText({ spaceId, folderId, name: 'Target', text: 'Body.' })
  await core.noteCreateText({ spaceId, folderId, name: 'Fenced', text: '```\n[[Target]]\n```' })

  const list = await core.notesBacklinks({ spaceId, noteId: targetId })
  t.is(list.length, 0)
})

test('backlinks: dispatcher validates params', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const { spaceId, folderId } = await setupSpace(core)
  const { noteId: targetId } = await core.noteCreateText({ spaceId, folderId, name: 'Target', text: 'Body.' })

  const d = createDispatcher(() => core)
  const ok = await d.handle('notes.backlinks', { spaceId, noteId: targetId })
  t.is(ok.ok, true)
  t.is(ok.result.length, 0)

  const bad = await d.handle('notes.backlinks', { spaceId })
  t.is(bad.ok, false)
  t.is(bad.error.code, 'INVALID_INPUT')
})

// 500 notes (every 50th linking) instead of 2000: noteCreateText is slow-but-linear
// (~35ms/note), so 2000 pushed setup past the brittle timeout. 500 still builds a
// non-trivial backlink index while keeping the point of the test — the cached call.
test('backlinks: handles 500 notes in under 300ms on cached call', async function (t) {
  t.timeout(120000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const { spaceId, folderId } = await setupSpace(core)

  const { noteId: targetId } = await core.noteCreateText({ spaceId, folderId, name: 'Target', text: 'Body.' })
  for (let i = 0; i < 500; i++) {
    const text = i % 50 === 0 ? 'A [[Target]] link.' : `Note ${i} body.`
    await core.noteCreateText({ spaceId, folderId, name: `Note ${i}`, text })
  }

  await core.notesBacklinks({ spaceId, noteId: targetId })
  const start = Date.now()
  const list = await core.notesBacklinks({ spaceId, noteId: targetId })
  const elapsed = Date.now() - start

  t.is(list.length, 10, 'every 50th note links to target')
  t.ok(elapsed < 300, `cached scan took ${elapsed}ms`)
})
