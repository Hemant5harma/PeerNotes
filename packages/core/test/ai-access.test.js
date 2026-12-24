const test = require('brittle')
const tmp = require('test-tmp')
const SpacesCore = require('../lib/core')
const createDispatcher = require('../lib/dispatcher')

test('Assistants can find shared handwriting by title but cannot read strokes or edit the ink log', async (t) => {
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
