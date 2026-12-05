import { register } from 'node:module'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Enable extensionless relative import resolution for TypeScript source files.
register(new URL('./ts-extension-loader.mjs', import.meta.url).toString())

const { createCoreToolDispatcher } = await import('../src/core-tools.ts')

// The adapter translates tool names into core v2 RPCs, so drive it through a
// real SpacesCore and its real dispatcher (CommonJS packages/core).
const { createRequire } = await import('node:module')
const require = createRequire(import.meta.url)
const { SpacesCore, createDispatcher } = require('../../core/index.js')

function assert(condition, message) {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`)
  }
}

async function run() {
  const dir = await mkdtemp(join(tmpdir(), 'peernotes-mcp-core-tools-'))
  const core = new SpacesCore({ storageDir: dir, bootstrap: [] })
  await core.open()
  const coreDispatcher = createDispatcher(() => core)
  const tools = createCoreToolDispatcher(coreDispatcher)

  // ensure a personal space exists
  await core.ensurePersonalSpace()
  const spaces = await coreDispatcher.handle('spaces.list', {})
  assert(spaces.ok, 'spaces.list should succeed')
  const spaceId = spaces.result[0].spaceId

  try {
    // create_note → read_note round-trip
    const created = await tools.handle('create_note', {
      spaceId,
      name: 'Adapter test',
      body: 'The zanzibar fox jumps.'
    })
    assert(created.ok, 'create_note should succeed')
    const noteId = created.result.noteId

    const read = await tools.handle('read_note', { spaceId, noteId })
    assert(read.ok, 'read_note should succeed')
    assert(read.result.body === 'The zanzibar fox jumps.', 'read_note should return the body')
    assert(read.result.name === 'Adapter test', 'read_note should return the name')
    assert(!('ydoc' in read.result), 'read_note should strip the ydoc')

    // search_notes finds it
    const search = await tools.handle('search_notes', { spaceId, query: 'zanzibar' })
    assert(search.ok, 'search_notes should succeed')
    assert(
      search.result.some((n) => n.noteId === noteId),
      'search_notes should find the note'
    )

    // append_to_note appends on a new line
    const appended = await tools.handle('append_to_note', { spaceId, noteId, text: 'Appended line.' })
    assert(appended.ok, 'append_to_note should succeed')
    const afterAppend = await tools.handle('read_note', { spaceId, noteId })
    assert(
      afterAppend.result.body === 'The zanzibar fox jumps.\nAppended line.',
      'append_to_note should append on a new line'
    )

    // concurrent appends: neither is lost (core CAS + editBody retry)
    const par = await Promise.all([
      tools.handle('append_to_note', { spaceId, noteId, text: 'Parallel one.' }),
      tools.handle('append_to_note', { spaceId, noteId, text: 'Parallel two.' })
    ])
    assert(
      par.every((r) => r.ok),
      'both parallel appends should succeed'
    )
    const afterPar = (await tools.handle('read_note', { spaceId, noteId })).result.body
    assert(afterPar.includes('Parallel one.') && afterPar.includes('Parallel two.'), 'both parallel appends survive')

    // deterministic race: a competing write lands between the read and the write
    let injected = false
    const racing = createCoreToolDispatcher({
      handle: async (method, params) => {
        if (method === 'notes.updateText' && !injected) {
          injected = true
          const cur = (await coreDispatcher.handle('notes.get', { spaceId, noteId })).result.body
          await core.noteUpdateText({ spaceId, noteId, text: cur + '\nRacer.' })
        }
        return coreDispatcher.handle(method, params)
      }
    })
    const raced = await racing.handle('append_to_note', { spaceId, noteId, text: 'Mine.' })
    assert(raced.ok, 'append after conflict should succeed via retry')
    const afterRace = (await tools.handle('read_note', { spaceId, noteId })).result.body
    assert(afterRace.includes('Racer.') && afterRace.includes('Mine.'), 'racer and retried append both present')

    // rename_note
    const renamed = await tools.handle('rename_note', { spaceId, noteId, name: 'Renamed by test' })
    assert(renamed.ok, 'rename_note should succeed')
    const afterRename = await tools.handle('read_note', { spaceId, noteId })
    assert(afterRename.result.name === 'Renamed by test', 'rename_note should change the name')

    // move_note (create a folder first)
    const folder = await tools.handle('create_folder', { spaceId, name: 'Subfolder' })
    assert(folder.ok, 'create_folder should succeed')
    const moved = await tools.handle('move_note', { spaceId, noteId, folderId: folder.result.folderId })
    assert(moved.ok, 'move_note should succeed')
    const afterMove = await tools.handle('read_note', { spaceId, noteId })
    assert(afterMove.result.folderId === folder.result.folderId, 'move_note should change the folder')

    // create_folder with a bogus parentId is rejected before folders.create runs
    {
      let createCalled = false
      const watched = createCoreToolDispatcher({
        handle: async (method, params) => {
          if (method === 'folders.create') createCalled = true
          return coreDispatcher.handle(method, params)
        }
      })
      const badCreate = await watched.handle('create_folder', {
        spaceId,
        name: 'Bad parent',
        parentId: 'does-not-exist'
      })
      assert(!badCreate.ok, 'create_folder with bogus parentId should fail')
      assert(badCreate.error.code === 'NOT_FOUND', 'bogus parentId should return NOT_FOUND')
      assert(!createCalled, 'folders.create should not be called for bogus parentId')
    }

    // move_folder with a bogus parentId is rejected before folders.update runs
    {
      let updateCalled = false
      const watched = createCoreToolDispatcher({
        handle: async (method, params) => {
          if (method === 'folders.update') updateCalled = true
          return coreDispatcher.handle(method, params)
        }
      })
      const badMove = await watched.handle('move_folder', {
        spaceId,
        folderId: folder.result.folderId,
        parentId: 'does-not-exist'
      })
      assert(!badMove.ok, 'move_folder with bogus parentId should fail')
      assert(badMove.error.code === 'NOT_FOUND', 'bogus parentId should return NOT_FOUND')
      assert(!updateCalled, 'folders.update should not be called for bogus parentId')
    }

    // delete_note (soft: disappears from listings)
    const deleted = await tools.handle('delete_note', { spaceId, noteId })
    assert(deleted.ok, 'delete_note should succeed')
    const tree = await tools.handle('get_tree', { spaceId })
    assert(tree.ok, 'get_tree should succeed after delete')
    assert(!tree.result.notes.some((n) => n.noteId === noteId), 'deleted note should not be listed')

    // Notes grow past 200,000 chars through small edits; the edit tools send the
    // whole body as text/expectedText, so they must keep working on such a note.
    const big = await tools.handle('create_note', { spaceId, name: 'Big note', body: 'a'.repeat(150000) })
    assert(big.ok, 'create_note with a 150k body should succeed')
    const grown = await tools.handle('append_to_note', { spaceId, noteId: big.result.noteId, text: 'b'.repeat(60000) })
    assert(grown.ok, `append_to_note past 200,000 chars should succeed (${grown.error?.code})`)
    const tail = await tools.handle('append_to_note', { spaceId, noteId: big.result.noteId, text: 'tail' })
    assert(tail.ok, `append_to_note on a note over 200,000 chars should succeed (${tail.error?.code})`)
    const bigBody = (await tools.handle('read_note', { spaceId, noteId: big.result.noteId })).result.body
    assert(bigBody.length === 210006 && bigBody.endsWith('b\ntail'), 'the big note keeps both appends')

    // attachments via the real core RPC
    const put = await coreDispatcher.handle('attachment.put', {
      spaceId,
      name: 'notes.txt',
      mime: 'text/plain',
      data: Buffer.from('attachment text payload', 'utf8').toString('base64')
    })
    assert(put.ok, 'attachment.put should succeed')

    const list = await tools.handle('list_attachments', { spaceId })
    assert(list.ok, 'list_attachments should succeed')
    assert(
      list.result.some((a) => a.hash === put.result.hash),
      'list_attachments should list the attachment'
    )

    const text = await tools.handle('read_attachment_text', { spaceId, hash: put.result.hash })
    assert(text.ok, 'read_attachment_text should succeed')
    assert(text.result.text === 'attachment text payload', 'read_attachment_text should return the text')
    assert(text.result.name === 'notes.txt', 'read_attachment_text should return the name')

    // C14: list_folder without a folder lists the root level only; C1: read_attachment_text
    // refuses on size metadata before loading the blob. Driven with a recording fake core.
    {
      const calls = []
      const fake = {
        async handle(method) {
          calls.push(method)
          switch (method) {
            case 'folders.list':
              return {
                ok: true,
                result: [
                  { folderId: 'f-root', parentId: null, name: 'Root' },
                  { folderId: 'f-sub', parentId: 'f-root', name: 'Sub' }
                ]
              }
            case 'notes.list':
              return {
                ok: true,
                result: [
                  { noteId: 'n-root', folderId: null, name: 'At root' },
                  { noteId: 'n-in-root-folder', folderId: 'f-root', name: 'In folder' },
                  { noteId: 'n-sub', folderId: 'f-sub', name: 'Deep' }
                ]
              }
            case 'attachments.list':
              return {
                ok: true,
                result: [
                  { hash: 'big', size: 50 * 1024 * 1024 },
                  { hash: 'small', size: 10 },
                  { hash: 'nosize' },
                  { hash: 'invalid-size', size: NaN }
                ]
              }
            case 'attachment.get':
              return { ok: true, result: { name: 'small.txt', data: Buffer.from('hi', 'utf8').toString('base64') } }
            default:
              return { ok: false, error: { code: 'INTERNAL', message: method } }
          }
        }
      }
      const fakeTools = createCoreToolDispatcher(fake)

      const rootList = await fakeTools.handle('list_folder', { spaceId: 's' })
      assert(rootList.ok, 'list_folder without a folder should succeed')
      assert(
        rootList.result.notes.length === 1 && rootList.result.notes[0].noteId === 'n-root',
        'list_folder without a folder returns only root notes'
      )
      assert(
        rootList.result.folders.length === 1 && rootList.result.folders[0].folderId === 'f-root',
        'list_folder without a folder returns only top-level folders'
      )
      const inFolder = await fakeTools.handle('list_folder', { spaceId: 's', folderId: 'f-root' })
      assert(
        inFolder.result.notes.length === 1 && inFolder.result.notes[0].noteId === 'n-in-root-folder',
        'list_folder with a folder returns that folder notes'
      )

      calls.length = 0
      const tooBig = await fakeTools.handle('read_attachment_text', { spaceId: 's', hash: 'big' })
      assert(
        !tooBig.ok && tooBig.error.code === 'INVALID_INPUT',
        'read_attachment_text refuses an oversized attachment'
      )
      assert(!calls.includes('attachment.get'), 'the oversized blob is never loaded (attachment.get not called)')
      const small = await fakeTools.handle('read_attachment_text', { spaceId: 's', hash: 'small' })
      assert(small.ok && small.result.text === 'hi', 'a small attachment still reads')
      // No size metadata (unknown hash, or no numeric size): refuse without loading the blob.
      for (const hash of ['unknown', 'nosize', 'invalid-size']) {
        calls.length = 0
        const res = await fakeTools.handle('read_attachment_text', { spaceId: 's', hash })
        assert(!res.ok && res.error.code === 'NOT_FOUND', `read_attachment_text without a size (${hash}) is NOT_FOUND`)
        assert(!calls.includes('attachment.get'), `the blob without a size (${hash}) is never loaded`)
      }
    }

    // unsupported tool
    const unsupported = await tools.handle('get_backlinks', { spaceId, noteId })
    assert(!unsupported.ok, 'get_backlinks should not be supported')
    assert(unsupported.error.code === 'NOT_SUPPORTED', 'unsupported tool should return NOT_SUPPORTED')
    assert(
      unsupported.error.message === 'This tool is not available in PeerNotes desktop yet',
      'NOT_SUPPORTED message should match the desktop adapter'
    )
  } finally {
    await core.close()
    await rm(dir, { recursive: true, force: true })
  }

  console.log('PASS')
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
