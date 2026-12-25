import { register, createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
register(new URL('./ts-extension-loader.mjs', import.meta.url).toString())
const { createCoreToolDispatcher, createMcpServer } = await import('../src/index.ts')
const { testHandwriting } = await import('./handwriting.test.mjs')
const { SpacesCore, createDispatcher } = createRequire(import.meta.url)('@peernotes/core')

const dir = await mkdtemp(join(tmpdir(), 'peernotes-mcp-core-'))
const core = new SpacesCore({ storageDir: dir, bootstrap: [] })
await core.open()
try {
  await core.ensurePersonalSpace()
  await core.account.reconcile() // Finish the initial display-name write before checking grants.
  const { spaceId } = (await core.listSpaces())[0]
  const { folderId } = (await core.foldersList({ spaceId }))[0]
  const rpc = createDispatcher(() => core)
  const tools = createCoreToolDispatcher(rpc)
  const grants = {
    spaces: { [spaceId]: 'write' },
    askBeforeEachWrite: true,
    customizeAppearance: false,
    manageTemplatesSmartFolders: false
  }
  const approvals = []
  let onApprove = async () => true
  const { client } = await createMcpServer({
    dispatcher: tools,
    permissions: grants,
    approveWrite: async (request) => {
      approvals.push(request)
      return onApprove(request)
    }
  }).connect()
  try {
    const call = (name, params = {}) => client.callTool({ name, arguments: { spaceId, ...params } })
    const ok = async (name, p) => {
      const r = await call(name, p)
      assert.ok(!r.isError, r.content[0].text)
      return JSON.parse(r.content[0].text)
    }
    assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), [
      'append_to_note',
      'create_note',
      'get_tree',
      'list_folder',
      'list_recent',
      'list_spaces',
      'read_note',
      'search_notes',
      'update_note'
    ])
    assert.deepEqual(
      (await ok('list_spaces')).map((s) => s.spaceId),
      [spaceId]
    )
    assert.ok((await call('create_note', { name: 'Draft', body: 'x' })).isError)
    assert.equal(approvals.length, 0)
    grants.destination = { spaceId, folderId }
    assert.equal((await ok('list_spaces'))[0].defaultFolderId, folderId)
    const privateFolder = await core.folderCreate({ spaceId, name: 'Off limits', parentId: folderId })
    assert.ok(
      (await rpc.handle('privacy.set', { spaceId, kind: 'folder', id: privateFolder.folderId, private: true })).ok
    )
    grants.destination = { spaceId, folderId: privateFolder.folderId }
    assert.ok(!('defaultFolderId' in (await ok('list_spaces'))[0]))
    assert.ok((await call('create_note', { name: 'Do not save', body: 'X' })).isError)
    assert.equal(approvals.length, 0)
    grants.destination = { spaceId, folderId }
    const { noteId } = await ok('create_note', { name: 'Draft', body: 'The zanzibar fox jumps.' })
    assert.equal(approvals[0].folderName, (await core.foldersList({ spaceId }))[0].name)
    assert.equal(approvals[0].text, 'The zanzibar fox jumps.')
    assert.equal((await ok('search_notes', { query: 'zanzibar' }))[0].noteId, noteId)
    assert.ok((await ok('list_folder', { folderId })).notes.some((n) => n.noteId === noteId))
    await ok('append_to_note', { noteId, text: 'Appended line.' })
    const note = await ok('read_note', { noteId })
    assert.equal(note.body, 'The zanzibar fox jumps.\nAppended line.')
    assert.ok(!('ydoc' in note))
    await ok('update_note', { noteId, body: 'Updated' })
    assert.equal(approvals.at(-1).previous, note.body)
    const history = await core.noteHistory({ spaceId, noteId })
    assert.ok(history.some((v) => v.kind === 'ai'))
    // No implicit retry on a new body the person never approved.
    onApprove = async () => {
      await core.noteUpdateText({ spaceId, noteId, text: 'Human change' })
      return true
    }
    assert.ok((await call('append_to_note', { noteId, text: 'Mine' })).isError)
    assert.equal((await ok('read_note', { noteId })).body, 'Human change')
    onApprove = async () => true
    const big = await ok('create_note', { folderId, name: 'Big', body: 'a'.repeat(150000) })
    await ok('append_to_note', { noteId: big.noteId, text: 'b'.repeat(60000) })
    await ok('append_to_note', { noteId: big.noteId, text: 'tail' })
    assert.ok((await ok('read_note', { noteId: big.noteId })).body.endsWith('tail'))
    const put = await core.attachmentPut({
      spaceId,
      name: 'secret.txt',
      mime: 'text/plain',
      data: Buffer.from('hidden').toString('base64')
    })
    assert.ok((await rpc.handle('privacy.set', { spaceId, kind: 'note', id: noteId, private: true })).ok)
    const before = approvals.length
    const denied = await call('read_note', { noteId })
    assert.ok(denied.isError)
    assert.deepEqual(denied.content, (await call('read_note', { noteId: '0'.repeat(32) })).content)
    assert.ok((await call('update_note', { noteId, body: 'oops' })).isError)
    assert.ok(!JSON.stringify(await ok('get_tree')).includes(noteId))
    assert.deepEqual(await ok('search_notes', { query: 'Human change' }), [])
    for (const name of [
      'list_versions',
      'restore_version',
      'get_backlinks',
      'get_outgoing_links',
      'list_attachments',
      'read_attachment_text',
      'get_daily_note',
      'move_folder',
      'delete_note',
      'move_note',
      'rename_note',
      'set_note_properties',
      'privacy.set'
    ]) {
      assert.ok((await call(name, { noteId, hash: put.hash })).isError, name)
    }
    assert.equal(approvals.length, before)
    assert.equal((await core.noteGet({ spaceId, noteId })).body, 'Human change')
    await testHandwriting(core, rpc, spaceId, folderId)
  } finally {
    await client.close()
  }
} finally {
  await core.close()
  await rm(dir, { recursive: true, force: true })
}
console.log('PASS')
