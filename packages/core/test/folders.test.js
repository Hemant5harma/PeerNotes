const test = require('brittle')
const tmp = require('test-tmp')
const SpacesCore = require('../lib/core')
const createDispatcher = require('../lib/dispatcher')
const reader = require('../lib/reader')
const SearchIndex = require('../lib/search-index')
const { compareFolders, orderBetween } = require('../lib/order')
const { fakeView, newId, testnet, waitFor } = require('./helpers')
const K = require('../lib/keys')

async function setup(t) {
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  const space = await core.ensurePersonalSpace({ seed: false })
  return { core, space, spaceId: space.id }
}

test('editor metadata omits hidden notes, duplicate titles, excerpts and attachment previews', async (t) => {
  const { core, spaceId } = await setup(t)
  const view = fakeView()
  const folderId = newId()
  const hidden = newId()
  await view.put(K.folder(folderId), { folderId, parentId: null, name: 'Visible', order: 'a0' })
  await view.put(K.folder(hidden), { folderId: hidden, parentId: null, deleted: true })
  const names = [' Plan ', 'PLAN', '   ', 'Trash', 'Hidden', 'Meeting']
  for (const [i, name] of names.entries()) {
    const noteId = String(i).padStart(32, '0')
    await view.put(K.note(noteId), {
      noteId,
      name,
      folderId: i === 4 ? hidden : folderId,
      deleted: i === 3,
      excerpt: 'Long preview'
    })
  }
  const file = { hash: 'aa'.repeat(32), name: 'Cover', mime: 'image/png', size: 42 }
  await view.put(K.att(file.hash), { ...file, thumb: 'thumbnail', w: 100, h: 50 })
  await view.put(K.att('bb'.repeat(32)), { ...file, deleted: true })
  let folderReads = 0
  const stream = view.createReadStream
  view.createReadStream = (range, options) => {
    if (range.gte === 'folder/') folderReads++
    return stream(range, options)
  }
  const api = Object.create(core)
  api.spaces = new Map([[spaceId, { view }]])
  const d = createDispatcher(() => api, { mobile: true })
  const list = await api.notesList({ spaceId, folderId })
  t.is(folderReads, 1)
  t.is(list.length, 5, 'explicitly trashed notes stay available')
  t.is(list[3].deleted, true)
  list[0].name = 'mutated a copy'
  t.alike((await d.handle('notes.titles', { spaceId })).result, ['Plan', 'Meeting'])
  t.alike((await d.handle('attachments.metadata', { spaceId })).result, [file])
  t.is((await api.attachmentsList({ spaceId }))[0].thumb, 'thumbnail')
  t.is((await d.handle('notes.titles', { spaceId: 'bad' })).error.code, 'INVALID_INPUT')
  t.is((await d.handle('attachments.metadata', { spaceId: 'ff'.repeat(32) })).error.code, 'NOT_FOUND')
})

test('backlink scans finish safely when a remote update invalidates an in-flight cache', async function (t) {
  const view = fakeView()
  const folderId = newId()
  const noteId = newId()
  const spaceId = newId()
  await view.put(K.folder(folderId), { folderId, parentId: null, name: 'Root', order: 'a0', deleted: false })
  await view.put(K.note(noteId), { noteId, folderId, name: 'Target', deleted: false })
  let entered
  let release
  const started = new Promise((resolve) => {
    entered = resolve
  })
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const stream = view.createReadStream.bind(view)
  view.createReadStream = (range) => {
    if (range.gte !== 'note/') return stream(range)
    return (async function* () {
      entered()
      await gate
      yield* stream(range)
    })()
  }
  const pending = reader.backlinksFor(view, spaceId, noteId)
  await started
  reader.invalidateBacklinksCache(spaceId)
  release()
  t.alike(await pending, [], 'invalidation does not turn a completed scan into null')
})

test('folder deletion hides the subtree in lists, search and cached backlinks; restore brings it back', async function (t) {
  t.timeout(60000)
  const { core, space, spaceId } = await setup(t)
  const { folderId: root } = await core.folderCreate({ spaceId, name: 'Root' })
  const { folderId: child } = await core.folderCreate({ spaceId, name: 'Child', parentId: root })
  const { folderId: outside } = await core.folderCreate({ spaceId, name: 'Outside' })
  const { noteId: target } = await core.noteCreateText({ spaceId, folderId: outside, name: 'Target', text: '' })
  for (const folderId of [root, child]) {
    await core.noteCreateText({ spaceId, folderId, name: 'Hidden', text: 'needle [[Target]]' })
  }
  t.is((await core.notesBacklinks({ spaceId, noteId: target })).length, 2)
  t.alike((await core.noteTitles({ spaceId })).sort(), ['Hidden', 'Target'])
  const index = new SearchIndex()
  await index.build(space.view)
  t.is(index.search('needle').length, 2)
  await core.folderDelete({ spaceId, folderId: root })
  t.alike(await core.noteTitles({ spaceId }), ['Target'])
  t.alike(
    (await core.foldersList({ spaceId })).map((f) => f.folderId),
    [outside]
  )
  t.alike(
    (await core.notesList({ spaceId })).map((n) => n.noteId),
    [target]
  )
  t.alike(await core.notesList({ spaceId, folderId: child }), [])
  t.alike(await core.notesBacklinks({ spaceId, noteId: target }), [])
  await index.build(space.view)
  t.alike(index.search('needle'), [])
  t.is((await reader.getFolder(space.view, child)).deleted, false)
  await core.folderRestore({ spaceId, folderId: root })
  t.is((await core.foldersList({ spaceId })).length, 3)
  t.is((await core.notesList({ spaceId })).length, 3)
  t.is((await core.notesBacklinks({ spaceId, noteId: target })).length, 2)
  await index.build(space.view)
  t.is(index.search('needle').length, 2)
})

test('mobile create rejects a hidden destination and mobile move reports its apply rejection', async function (t) {
  t.timeout(60000)
  const { core, space, spaceId } = await setup(t)
  const mobile = createDispatcher(() => core, { mobile: true })
  const desktop = createDispatcher(() => core)
  const { folderId: root } = await core.folderCreate({ spaceId, name: 'Root' })
  const { folderId: child } = await core.folderCreate({ spaceId, name: 'Child', parentId: root })
  const { folderId: outside } = await core.folderCreate({ spaceId, name: 'Outside' })
  const created = await mobile.handle('notes.createText', { spaceId, folderId: outside, name: 'Source', text: 'Saved' })
  t.is(created.ok, true)
  const { noteId } = created.result
  await core.folderDelete({ spaceId, folderId: root })

  for (const folderId of [root, child]) {
    const params = { spaceId, folderId, name: 'Hidden draft', text: 'Draft' }
    t.alike(await mobile.handle('notes.createText', params), {
      ok: false,
      error: { code: 'NOT_FOUND', message: 'Folder not found' }
    })
  }
  t.alike(
    (await reader.listNotes(space.view)).map((note) => note.noteId),
    [noteId]
  )
  const move = { spaceId, noteId, folderId: child }
  t.alike(await mobile.handle('notes.move', move), {
    ok: false,
    error: { code: 'NOT_FOUND', message: 'unknown-parent' }
  })
  t.alike(await desktop.handle('notes.move', move), { ok: true, result: {} })
  t.is((await reader.getNote(space.view, noteId)).folderId, outside)
  await core.folderRestore({ spaceId, folderId: root })
  t.alike(await mobile.handle('notes.move', move), { ok: true, result: {} })
  t.is((await reader.getNote(space.view, noteId)).folderId, child)
})

test('folder default orders preserve creation order and reader ties agree across views', async function (t) {
  t.timeout(60000)
  const { core, spaceId } = await setup(t)
  const names = ['Zulu', 'Beta', 'Alpha']
  for (const name of names) await core.folderCreate({ spaceId, name })
  const folders = await core.foldersList({ spaceId })
  t.alike(
    folders.map((f) => f.name),
    names
  )
  t.ok(folders[0].order < folders[1].order && folders[1].order < folders[2].order)
  const records = [
    ...folders,
    ...['ideas', 'Ideas', 'apple'].map((name) => ({
      folderId: newId(),
      parentId: null,
      name,
      order: 'a0',
      deleted: false
    }))
  ]
  const views = [fakeView(), fakeView()]
  for (const [i, view] of views.entries()) {
    for (const f of i ? [...records].reverse() : records) await view.put(K.folder(f.folderId), f)
  }
  t.alike(await reader.effectiveFolders(views[0]), await reader.effectiveFolders(views[1]))
  t.alike(
    (await reader.effectiveFolders(views[0])).map((f) => f.folderId),
    [...records].sort(compareFolders).map((f) => f.folderId)
  )
  t.ok(orderBetween('a0', 'a1') > 'a0' && orderBetween('a0', 'a1') < 'a1')
  let key = 'a0'
  for (let i = 0; i < 2000; i++) {
    const next = orderBetween(key, null)
    if (next <= key || next.length > 200) throw new Error('Order failed at sibling ' + i)
    key = next
  }
  t.pass('2000 default sibling orders fit the schema and keep increasing')
  const long = 'z'.repeat(200)
  t.ok(orderBetween(long, null) > long)
})

test('duplicate live sibling names are refused on create and rename, but other parents and deleted names are allowed', async function (t) {
  t.timeout(60000)
  const { core, spaceId } = await setup(t)
  const { folderId } = await core.folderCreate({ spaceId, name: 'Ideas' })
  await t.exception(core.folderCreate({ spaceId, name: 'ideas' }), { code: 'NAME_TAKEN' })
  const { folderId: other } = await core.folderCreate({ spaceId, name: 'Other' })
  await t.exception(core.folderUpdate({ spaceId, folderId: other, name: 'IDEAS' }), { code: 'NAME_TAKEN' })
  await core.folderUpdate({ spaceId, folderId, name: 'IDEAS' })
  await core.folderCreate({ spaceId, parentId: other, name: 'Ideas' })
  await core.folderDelete({ spaceId, folderId })
  await core.folderCreate({ spaceId, name: 'ideas' })
  t.is((await core.foldersList({ spaceId })).filter((f) => f.parentId === null).length, 2)
})

test('two devices agree on folder order and remote deletion invalidates cached backlinks', async function (t) {
  t.timeout(120000)
  const tn = await testnet(t)
  const a = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  const b = new SpacesCore({ storageDir: await tmp(t), bootstrap: tn.bootstrap })
  await a.open()
  await b.open()
  t.teardown(() => a.close())
  t.teardown(() => b.close())
  const spaceId = (await a.createSharedSpace('Folders')).id
  const invite = await a.createInvite({ spaceId, role: 'editor' })
  await b.joinSpace({ invite: invite.invite })
  await waitFor(() => b.spaces.get(spaceId)?.writable)
  const { folderId: root } = await a.folderCreate({ spaceId, name: 'Zulu' })
  await a.folderCreate({ spaceId, name: 'Beta' })
  const { folderId: outside } = await a.folderCreate({ spaceId, name: 'Alpha' })
  const { folderId: child } = await a.folderCreate({ spaceId, parentId: root, name: 'Child' })
  const { noteId } = await a.noteCreateText({ spaceId, folderId: outside, name: 'Target', text: '' })
  await a.noteCreateText({ spaceId, folderId: child, name: 'Source', text: '[[Target]]' })
  await waitFor(
    async () =>
      (await b.notesList({ spaceId })).length === 2 && (await b.notesBacklinks({ spaceId, noteId })).length === 1
  )
  const ids = (list) => list.map((f) => f.folderId)
  t.alike(ids(await a.foldersList({ spaceId })), ids(await b.foldersList({ spaceId })))
  t.alike(
    (await b.foldersList({ spaceId })).filter((f) => f.parentId === null).map((f) => f.name),
    ['Zulu', 'Beta', 'Alpha']
  )
  t.is((await b.notesBacklinks({ spaceId, noteId })).length, 1)
  await a.folderDelete({ spaceId, folderId: root })
  await waitFor(
    async () =>
      (await b.foldersList({ spaceId })).length === 2 && (await b.notesBacklinks({ spaceId, noteId })).length === 0
  )
  t.alike(await b.notesBacklinks({ spaceId, noteId }), [])
  await t.exception(a.folderCreate({ spaceId, parentId: child, name: 'Blocked' }), { code: 'INVALID_INPUT' })
  await a.folderRestore({ spaceId, folderId: root })
  await waitFor(async () => (await b.foldersList({ spaceId })).length === 4)
  t.is((await b.notesBacklinks({ spaceId, noteId })).length, 1)
})

test('markdown import reuses an existing folder whose name differs only in case', async function (t) {
  const { core, spaceId } = await setup(t)
  const { importMarkdownFolder } = require('../lib/import-export')
  const { folderId } = await core.folderCreate({ spaceId, name: 'Notes' })
  await importMarkdownFolder(core, spaceId, [{ name: 'notes/a.md', content: '# A' }])
  const folders = await core.foldersList({ spaceId })
  t.is(folders.length, 1, 'no NAME_TAKEN and no duplicate folder')
  const notes = await core.notesList({ spaceId, folderId })
  t.is(notes.length, 1, 'the note lands in the existing folder')
})
