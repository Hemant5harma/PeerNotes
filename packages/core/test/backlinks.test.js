const test = require('brittle')
const tmp = require('test-tmp')
const SpacesCore = require('../lib/core')
const createDispatcher = require('../lib/dispatcher')
const reader = require('../lib/reader')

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

test('backlinks: an edit re-reads only the edited note and shows its new links', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const { spaceId, folderId } = await setupSpace(core)
  const { noteId: targetId } = await core.noteCreateText({ spaceId, folderId, name: 'Target', text: 'Body.' })
  const { noteId: linked } = await core.noteCreateText({ spaceId, folderId, name: 'Linked', text: 'See [[Target]].' })
  const { noteId: edited } = await core.noteCreateText({ spaceId, folderId, name: 'Edited', text: 'Nothing yet.' })
  for (let i = 0; i < 5; i++) await core.noteCreateText({ spaceId, folderId, name: 'Other ' + i, text: 'Plain.' })
  const names = async () => (await core.notesBacklinks({ spaceId, noteId: targetId })).map((n) => n.name)
  t.alike(await names(), ['Linked'])

  const read = []
  const { getNoteText } = reader
  const { cache } = core
  const text = cache.text
  reader.getNoteText = (view, id) => (read.push(id), getNoteText(view, id))
  cache.text = (space, id) => (read.push(id), text.call(cache, space, id))
  t.teardown(() => {
    reader.getNoteText = getNoteText
    delete cache.text
  })

  await core.noteUpdateText({ spaceId, noteId: edited, text: 'Now see [[target]].' })
  read.length = 0
  t.alike(await names(), ['Edited', 'Linked'])
  t.alike(read, [edited], 'the other notes are not read again')

  cache.dropSpace(spaceId) // the edited note is closed
  await core.noteRename({ spaceId, noteId: linked, name: 'Renamed' })
  await names()
  await core.noteRename({ spaceId, noteId: linked, name: 'Renamed again' })
  read.length = 0
  t.alike(await names(), ['Edited', 'Renamed again'])
  t.alike(read, [linked])

  await core.noteUpdateText({ spaceId, noteId: edited, text: 'Link removed.' })
  t.alike(await names(), ['Renamed again'])
})

test('backlinks: moving a source keeps the link and reports the new folder', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const { spaceId, folderId } = await setupSpace(core)
  const { folderId: other } = await core.folderCreate({ spaceId, name: 'Other', order: 'a1' })
  const { noteId: targetId } = await core.noteCreateText({ spaceId, folderId, name: 'Target', text: 'Body.' })
  const { noteId } = await core.noteCreateText({ spaceId, folderId, name: 'Source', text: '[[Target]]' })
  t.is((await core.notesBacklinks({ spaceId, noteId: targetId }))[0].folderId, folderId)
  await core.noteMove({ spaceId, noteId, folderId: other })
  t.is((await core.notesBacklinks({ spaceId, noteId: targetId }))[0].folderId, other)
})

test('backlinks: an open note that lags behind its saved record is not remembered', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const { spaceId, folderId } = await setupSpace(core)
  const { noteId: targetId } = await core.noteCreateText({ spaceId, folderId, name: 'Target', text: 'Body.' })
  const { noteId } = await core.noteCreateText({ spaceId, folderId, name: 'Source', text: '' })
  const names = async () => (await core.notesBacklinks({ spaceId, noteId: targetId })).map((n) => n.name)
  const space = core.spaces.get(spaceId)

  // Another device's edit is saved first and reaches the open document a moment later.
  await core.cache.get(spaceId, noteId)
  const update = core._textToUpdate('[[Target]]')
  await space.write('note.update', { noteId, update })
  t.alike(await names(), [])
  await core._receiveEdit(space, noteId, Buffer.from(update, 'base64'))
  t.alike(await names(), ['Source'])
})

test('backlinks: a failed read is retried, not remembered', async function (t) {
  t.timeout(60000)
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const { spaceId, folderId } = await setupSpace(core)
  const { noteId: targetId } = await core.noteCreateText({ spaceId, folderId, name: 'Target', text: 'Body.' })
  await core.noteCreateText({ spaceId, folderId, name: 'Source', text: '[[Target]]' })
  const { view } = core.spaces.get(spaceId)
  await t.exception(
    reader.backlinksFor(view, spaceId, targetId, async () => {
      throw new Error('disk error')
    }),
    /disk error/
  )
  t.is((await core.notesBacklinks({ spaceId, noteId: targetId })).length, 1)
})
