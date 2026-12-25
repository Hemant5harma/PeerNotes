const test = require('brittle')
const tmp = require('test-tmp')
const SpacesCore = require('../lib/core')
const createDispatcher = require('../lib/dispatcher')
const { HEADER } = require('../lib/ink')
const { InkBook } = require('../../shared/src/ink.ts')

test('Ordinary assistant tools can find shared handwriting by title but cannot read strokes or edit the ink log', async (t) => {
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  await core.ensurePersonalSpace()
  const { spaceId } = (await core.listSpaces())[0]
  const { folderId } = (await core.foldersList({ spaceId }))[0]
  const { noteId } = await core.inkCreate({ spaceId, folderId, name: 'Sketchbook' })
  const params = { spaceId, noteId }
  const d = createDispatcher(() => core)
  const line = JSON.stringify({ kind: 'paper', id: 'strokeCanary', page: 'first', paper: 'grid' })
  t.ok((await d.handle('notes.inkAppend', { ...params, line })).ok)
  const { body } = await core.noteGet({ ...params, commitPending: true })
  t.ok(body.includes(line))
  let approvals = 0
  const call = (tool, args = {}) =>
    d.assistant(
      tool,
      { ...params, ...args },
      {
        permissions: () => ({ spaces: { [spaceId]: 'write' } }),
        approve: async () => {
          approvals++
          return true
        }
      }
    )
  t.is((await call('read_note')).body, 'Handwritten note')
  t.is((await call('search_notes', { query: 'Sketchbook' }))[0].excerpt, 'Handwritten note')
  t.alike(await call('search_notes', { query: 'strokeCanary' }), [])
  await t.exception(call('append_to_note', { text: 'bad' }), /Item unavailable/)
  await t.exception(call('update_note', { body: body + 'bad' }), /Item unavailable/)
  await t.exception(call('create_note', { folderId, name: 'Copy', body }), /Item unavailable/)
  t.is(approvals, 0)
  t.absent((await d.handle('privacy.writing', { ...params, text: 'selection' })).ok)
  t.absent((await d.handle('notes.updateText', { ...params, text: body + 'bad' })).ok)
  t.is((await core.inkRead(params)).body, body)
  t.ok((await d.handle('privacy.set', { spaceId, kind: 'note', id: noteId, private: true })).ok)
  await t.exception(call('read_note'), /Item unavailable/)
  t.alike(await call('search_notes', { query: 'Sketchbook' }), [])
})

test('Each assistant needs explicit grants for saved pages and private ink is unavailable to writing', async (t) => {
  const core = new SpacesCore({
    storageDir: await tmp(t),
    bootstrap: [],
    commitTiming: { idleMs: 60000, maxPendingMs: 60000 }
  })
  await core.open()
  t.teardown(() => core.close())
  const space = await core.ensurePersonalSpace({ seed: false })
  const spaceId = space.id
  const root = (await core.folderCreate({ spaceId, name: 'Lessons' })).folderId
  const { folderId } = await core.folderCreate({ spaceId, name: 'Sketches', parentId: root })
  const create = async (text) => (await core.noteCreateText({ spaceId, folderId, name: 'Lecture', text }, true)).noteId
  const draw = {
    kind: 'draw',
    id: 'privateMetadata',
    page: 'first',
    marker: false,
    color: 1,
    width: 4,
    points: [0, 0, 20, 4, 8, 57],
    author: 'never expose'
  }
  const body =
    HEADER +
    [
      draw,
      { ...draw, id: 'erased' },
      { ...draw, id: 'undone' },
      { kind: 'erase', id: 'e', page: 'first', ids: ['erased'] },
      { kind: 'toggle', id: 'undo', page: 'first', target: 'undone', enabled: false },
      { kind: 'move', id: 'move', page: 'first', ids: [draw.id], dx: 1, dy: 2, scale: 2 },
      { kind: 'page', id: 'page2', page: 'second', paper: 'grid' },
      { ...draw, id: 'removed', page: 'second' },
      { kind: 'remove', id: 'remove', page: 'second' },
      { kind: 'page', id: 'page3', page: 'third', paper: 'dotted' },
      { kind: 'order', id: 'order', page: 'third', before: 'first' }
    ]
      .map((action) => JSON.stringify(action) + '\n')
      .join('')
  const noteId = await create(body)
  const grants = { client: 'MCP', allowHandwriting: true, spaces: {}, folders: { [spaceId]: { [folderId]: 'read' } } }
  const d = createDispatcher(() => core)
  const tool = 'read_handwriting_page'
  const request = { spaceId, noteId, pageNumber: 2 }
  const call = (args = {}, permissions = () => grants) =>
    d.assistant(tool, { ...request, ...args }, { permissions, InkBook })
  const deny = (promise) => t.exception(promise, /Item unavailable/)
  t.alike(await call({ pageNumber: 1 }), { pageNumber: 1, pageCount: 2, paper: 'dotted', strokes: [] })
  const result = await call()
  const writing = () => d.handle('privacy.handwriting', { spaceId, noteId })
  t.alike(await writing(), { ok: true, result: { allowed: true } })
  t.alike(await d.writingPage(request, InkBook), result)
  await deny(d.writingPage({ ...request, pageNumber: 0 }, InkBook))
  t.absent((await d.handle('writingPage', request)).ok)
  for (const client of ['Claude', 'ChatGPT']) t.alike(await call({}, () => ({ ...grants, client })), result)
  t.alike(result, {
    pageNumber: 2,
    pageCount: 2,
    paper: 'plain',
    strokes: [{ color: 1, width: 4, marker: false, points: [4, 8, 20, 12, 24, 57] }]
  })
  t.absent((await d.handle(tool, request)).ok, 'ordinary RPC cannot invoke this tool')
  await deny(d.assistant(tool, { ...request, InkBook }, { permissions: () => grants }))
  for (const pageNumber of [undefined, '2', 0, -1, 1.5, 3, 1025]) await deny(call({ pageNumber }))
  for (const override of [
    { client: 'Claude', allowHandwriting: false },
    { client: 'ChatGPT', allowHandwriting: false },
    { client: undefined },
    { allowHandwriting: false },
    { allowHandwriting: 1 },
    { allowHandwriting: undefined },
    { folders: {} }
  ]) {
    await deny(call({ client: 'MCP', allowHandwriting: true }, () => ({ ...grants, ...override })))
  }
  let checks = 0
  await deny(call({}, () => (++checks > 2 ? { ...grants, allowHandwriting: false } : grants)))
  const context = { permissions: () => grants, InkBook }
  t.is((await d.assistant('read_note', request, context)).body, 'Handwritten note')
  t.alike(await d.assistant('search_notes', { spaceId, query: 'privateMetadata' }, context), [])
  await deny(d.assistant('update_note', { ...request, body: 'bad' }, context))
  const plain = await create('ordinary text')
  await deny(call({ noteId: plain }))
  t.absent((await d.handle('privacy.handwriting', { spaceId, noteId: plain })).ok)
  const broken = await create('<!-- peernotes:ink:2 -->\nfutureInkCanary')
  await deny(call({ noteId: broken }))
  t.is((await d.assistant('read_note', { spaceId, noteId: broken }, context)).body, 'Handwritten note')
  t.alike(await d.assistant('search_notes', { spaceId, query: 'futureInkCanary' }, context), [])
  const imported = await create('---\ntitle: Import\n---\n' + body)
  await deny(call({ noteId: imported }))
  t.is((await d.assistant('read_note', { spaceId, noteId: imported }, context)).body, 'Handwritten note')
  t.alike(await d.assistant('search_notes', { spaceId, query: 'privateMetadata' }, context), [])
  const reference = await create('The handwriting format is peernotes:ink:1 in a comment.')
  t.is(
    (await d.assistant('read_note', { spaceId, noteId: reference }, context)).body,
    'The handwriting format is [link] in a comment.'
  )
  await deny(call({ noteId: await create(body + '{"kind":"draw"}\n') }))
  const longStroke = { ...draw, points: Array(9000).fill(0) }
  const move = { kind: 'move', page: 'first', ids: Array(512).fill(draw.id), dx: 1, dy: 1, scale: 1 }
  for (const actions of [
    [longStroke, { ...move, id: 'one' }, { ...move, id: 'two' }],
    Array.from({ length: 4097 }, (_, i) => ({ ...draw, id: String(i) })),
    Array.from({ length: 34 }, (_, i) => ({ ...longStroke, id: String(i) }))
  ]) {
    const largeId = await create(HEADER)
    const size = actions.length > 128 ? 128 : 2
    for (let i = 0; i < actions.length; i += size) {
      const line = actions
        .slice(i, i + size)
        .map((a) => JSON.stringify(a))
        .join('\n')
      const result = await d.handle('notes.inkAppend', { spaceId, noteId: largeId, line })
      if (!result.ok) t.fail(JSON.stringify(result.error))
    }
    await core.commitNote(space, largeId)
    t.ok((await core.noteGet({ spaceId, noteId: largeId })).body.length > HEADER.length)
    await deny(call({ noteId: largeId, pageNumber: 1 }))
    t.is((await d.assistant('read_note', { spaceId, noteId: largeId }, context)).body, 'Handwritten note')
  }
  const mark = async (kind, id, value) =>
    t.ok((await d.handle('privacy.set', { spaceId, kind, id, private: value })).ok)
  await mark('folder', root, true)
  t.absent((await writing()).ok)
  await deny(d.writingPage(request, InkBook))
  await deny(call())
  await mark('folder', root, false)
  await mark('note', noteId, true)
  t.absent((await writing()).ok)
  await deny(d.writingPage(request, InkBook))
  await deny(call())
  await mark('note', noteId, false)
  t.alike(await call(), result)
  await core.notesOpen({ spaceId, noteId })
  const line = JSON.stringify({ kind: 'erase', id: 'hide', page: 'first', ids: [draw.id] })
  t.ok((await d.handle('notes.inkAppend', { spaceId, noteId, line })).ok)
  t.absent((await writing()).ok)
  await deny(d.writingPage(request, InkBook))
  await deny(call())
  await core.commitNote(space, noteId)
  t.alike((await call()).strokes, [])
  await core.notesClose({ spaceId, noteId })
  await core.noteDelete({ spaceId, noteId })
  await deny(call())
})

test('Private items override every assistant and inherited folder rule, including stale writes', async (t) => {
  const core = new SpacesCore({ storageDir: await tmp(t), bootstrap: [] })
  await core.open()
  t.teardown(() => core.close())
  await core.ensurePersonalSpace()
  const { spaceId } = (await core.listSpaces())[0]
  const root = (await core.foldersList({ spaceId }))[0].folderId
  const { folderId } = await core.folderCreate({ spaceId, name: 'Launch', parentId: root })
  const child = (await core.folderCreate({ spaceId, name: 'Sub', parentId: folderId })).folderId
  const { noteId } = await core.noteCreateText({ spaceId, folderId: child, name: 'SecretBudget', text: 'canary' })
  const open = (
    await core.noteCreateText({
      spaceId,
      folderId,
      name: 'Plan',
      text:
        'Work [[SecretBudget|confidential]] [SecretBudget](<peernotes://note/' +
        noteId +
        '>) ![canary](attachment:' +
        'a'.repeat(64) +
        ')'
    })
  ).noteId
  const d = createDispatcher(() => core)
  const mark = async (kind, id, value = true) => {
    const res = await d.handle('privacy.set', { spaceId, kind, id, private: value })
    t.ok(res.ok, JSON.stringify(res))
  }
  const grants = {
    spaces: { [spaceId]: 'write' },
    folders: { [spaceId]: { [child]: 'write' } },
    askBeforeEachWrite: true
  }
  let approvals = 0
  const call = (
    tool,
    p = {},
    approve = async () => {
      approvals++
      return true
    }
  ) => d.assistant(tool, { spaceId, ...p }, { permissions: () => grants, approve })
  t.is((await call('read_note', { noteId })).body, 'canary')
  await mark('note', noteId)
  for (const tool of [
    'read_note',
    'append_to_note',
    'update_note',
    'list_versions',
    'read_attachment_text',
    'delete_note',
    'get_daily_note'
  ]) {
    await t.exception(call(tool, { noteId, text: 'x', body: 'x' }), /Item unavailable/)
  }
  t.is(approvals, 0)
  for (const tool of ['get_tree', 'list_folder', 'list_recent', 'search_notes', 'read_note']) {
    const result = JSON.stringify(await call(tool, { folderId: child, query: 'secretbudget', noteId: open }))
    t.absent(result.includes(noteId) || /canary|SecretBudget|confidential/.test(result), tool)
  }
  t.is((await call('search_notes', { query: 'canary' })).length, 0)
  t.absent((await d.handle('privacy.writing', { spaceId, noteId, text: 'selection' })).ok)
  t.is((await call('read_note', { noteId: open })).body, 'Work [link] [link] [link]')
  t.absent((await d.handle('privacy.writing', { spaceId, noteId: open, text: 'see [[SecretBudget]]' })).ok)
  const preview = await d.handle('privacy.preview', { spaceId, grant: { level: 'write' } })
  t.ok(preview.ok)
  t.absent(JSON.stringify(preview.result).includes(noteId))
  t.ok(preview.result.notes.some((n) => n.noteId === open))
  await mark('folder', folderId)
  const marks = await d.handle('privacy.list', { spaceId })
  t.ok(marks.result.blockedFolders.includes(child))
  await t.exception(call('read_note', { noteId: open }), /Item unavailable/)
  await t.exception(call('create_note', { folderId: child, name: 'N', body: '' }), /Item unavailable/)
  await t.exception(call('list_folder', { folderId: child }), /Item unavailable/)
  t.absent(JSON.stringify(await call('get_tree')).includes('Launch'))
  await core.noteMove({ spaceId, noteId: open, folderId: root })
  await t.exception(call('read_note', { noteId: open }), /Item unavailable/)
  const writing = await d.handle('privacy.writing', { spaceId, noteId: open, text: 'ok' })
  t.absent(writing.ok)
  await mark('folder', folderId, false)
  await t.exception(call('read_note', { noteId }), /Item unavailable/)
  await mark('note', noteId, false)
  delete grants.spaces[spaceId]
  grants.folders[spaceId] = { [folderId]: 'read' }
  t.is((await call('read_note', { noteId })).body, 'canary')
  await t.exception(call('update_note', { noteId, body: 'X' }), /Item unavailable/)
  grants.folders[spaceId][folderId] = 'write'
  await t.exception(
    call('append_to_note', { noteId, text: 'X' }, async () => {
      await mark('note', noteId)
      return true
    }),
    /Item unavailable/
  )
  t.is((await core.noteGet({ spaceId, noteId })).body, 'canary')
  await mark('note', noteId, false)
  await t.exception(
    call('append_to_note', { noteId, text: 'X' }, async () => {
      grants.folders[spaceId][folderId] = 'off'
      return true
    }),
    /Item unavailable/
  )
  t.is((await core.noteGet({ spaceId, noteId })).body, 'canary')
  grants.folders[spaceId] = { [folderId]: 'write' }
  grants.destination = { spaceId, folderId: child }
  await t.exception(
    call('create_note', { name: 'Changed folder', body: 'a' }, async () => {
      grants.destination = { spaceId, folderId }
      return true
    }),
    /Item unavailable/
  )
  await t.exception(call('create_note', { folderId: '', name: 'Missing', body: '' }), /Item unavailable/)
  await t.exception(
    call('create_note', { folderId: child, name: 'Changed path', body: 'a' }, async (preview) => {
      t.ok(preview.folderName.endsWith('Launch › Sub'))
      await core.folderUpdate({ spaceId, folderId, name: 'Renamed' })
      return true
    }),
    /Item unavailable/
  )
  const listSpaces = core.listSpaces.bind(core)
  core.listSpaces = async () => (await listSpaces()).map((s) => ({ ...s, access: 'viewer' }))
  t.is((await call('read_note', { noteId })).body, 'canary')
  await t.exception(call('append_to_note', { noteId, text: 'X' }), /Item unavailable/)
  core.listSpaces = listSpaces
  await mark('note', noteId)
  await core.noteRename({ spaceId, noteId, name: 'Renamed private' })
  await core.noteMove({ spaceId, noteId, folderId })
  await core.noteDelete({ spaceId, noteId })
  await core.noteRestore({ spaceId, noteId })
  await t.exception(call('read_note', { noteId }), /Item unavailable/)
  await core.settingPut({ spaceId, key: 'ai.private.' + spaceId + '.note.' + noteId, value: 'invalid' })
  grants.spaces[spaceId] = 'write'
  await t.exception(call('get_tree'), /Item unavailable/)
})
