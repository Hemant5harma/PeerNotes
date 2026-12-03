import { register } from 'node:module'

// Enable extensionless relative import resolution for TypeScript source files.
register(new URL('./ts-extension-loader.mjs', import.meta.url).toString())

const { createCoreToolDispatcher } = await import('../src/core-tools.ts')

function assert(condition, message) {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`)
  }
}

// Drive the adapter through a mock dispatcher so each read RPC the pre-checks
// depend on (`spaces.list`, `folders.list`) returns exactly the state we want.
function mockDispatcher(handlers = {}) {
  const calls = []
  return {
    calls,
    async handle(method, params) {
      calls.push({ method, params })
      if (handlers[method]) return handlers[method](params)
      return { ok: true, result: null }
    }
  }
}

const ADMIN_SPACE = [{ spaceId: 'S', name: 'Shared', kind: 'shared', person: null, writable: true, role: 'admin' }]

async function run() {
  // Review fix: move_folder / create_folder with a missing parent report 'Parent folder not found'
  // instead of a silent success (the core drops the event as 'unknown-parent').
  {
    const dispatcher = mockDispatcher({
      'spaces.list': () => ({ ok: true, result: ADMIN_SPACE }),
      'folders.list': () => ({
        ok: true,
        result: [
          { folderId: 'f1', parentId: null, name: 'Notes', deleted: false },
          { folderId: 'gone', parentId: null, name: 'Old', deleted: true }
        ]
      })
    })
    const tools = createCoreToolDispatcher(dispatcher)
    for (const parentId of ['ghost', 'gone']) {
      const mv = await tools.handle('move_folder', { spaceId: 'S', folderId: 'f1', parentId })
      assert(!mv.ok && mv.error.message === 'Parent folder not found', `move_folder to ${parentId} parent should fail`)
      const cr = await tools.handle('create_folder', { spaceId: 'S', name: 'X', parentId })
      assert(
        !cr.ok && cr.error.message === 'Parent folder not found',
        `create_folder under ${parentId} parent should fail`
      )
    }
    assert(
      !dispatcher.calls.some((c) => c.method === 'folders.update' || c.method === 'folders.create'),
      'bad-parent writes must not reach the core'
    )
    const toRoot = await tools.handle('move_folder', { spaceId: 'S', folderId: 'f1', parentId: null })
    assert(toRoot.ok, 'move_folder to the root is still allowed')
    const rootCreate = await tools.handle('create_folder', { spaceId: 'S', name: 'Y' })
    assert(rootCreate.ok, 'create_folder at the root is still allowed')
  }

  // B6a: a viewer device's write is refused up front, before any write RPC.
  {
    const dispatcher = mockDispatcher({
      'spaces.list': () => ({ ok: true, result: [{ ...ADMIN_SPACE[0], role: 'viewer' }] })
    })
    const tools = createCoreToolDispatcher(dispatcher)
    const res = await tools.handle('create_note', { spaceId: 'S', name: 'Draft', body: '' })
    assert(!res.ok, 'viewer create_note should be refused')
    assert(res.error.code === 'NOT_WRITABLE', 'viewer refusal should be NOT_WRITABLE')
    assert(res.error.message.includes('read-only'), 'viewer refusal should say read-only')
    assert(!dispatcher.calls.some((c) => c.method === 'notes.createText'), 'viewer write must not reach the core')
  }

  // B6b: create_note / move_note with a missing folder report 'Folder not found'.
  {
    const dispatcher = mockDispatcher({
      'spaces.list': () => ({ ok: true, result: ADMIN_SPACE }),
      'folders.list': () => ({ ok: true, result: [{ folderId: 'f1', parentId: null, name: 'Notes', deleted: false }] })
    })
    const tools = createCoreToolDispatcher(dispatcher)

    const createMissing = await tools.handle('create_note', {
      spaceId: 'S',
      folderId: 'ghost',
      name: 'Draft',
      body: ''
    })
    assert(!createMissing.ok, 'create_note into a missing folder should fail')
    assert(createMissing.error.message === 'Folder not found', 'create_note missing folder should say Folder not found')

    const moveMissing = await tools.handle('move_note', { spaceId: 'S', noteId: 'n1', folderId: 'ghost' })
    assert(!moveMissing.ok, 'move_note into a missing folder should fail')
    assert(moveMissing.error.message === 'Folder not found', 'move_note missing folder should say Folder not found')

    assert(
      !dispatcher.calls.some((c) => c.method === 'notes.createText' || c.method === 'notes.move'),
      'missing-folder writes must not reach the core'
    )

    const createOk = await tools.handle('create_note', { spaceId: 'S', folderId: 'f1', name: 'Draft', body: '' })
    assert(createOk.ok, 'create_note into an existing folder should succeed')
    assert(
      dispatcher.calls.some((c) => c.method === 'notes.createText' && c.params.folderId === 'f1'),
      'create_note should pass the folder through'
    )
  }

  // B6c: move_folder refuses moving a folder into itself or a descendant.
  {
    const folders = [
      { folderId: 'A', parentId: null, name: 'A', deleted: false },
      { folderId: 'B', parentId: 'A', name: 'B', deleted: false },
      { folderId: 'C', parentId: 'B', name: 'C', deleted: false }
    ]
    const dispatcher = mockDispatcher({
      'spaces.list': () => ({ ok: true, result: ADMIN_SPACE }),
      'folders.list': () => ({ ok: true, result: folders })
    })
    const tools = createCoreToolDispatcher(dispatcher)

    const self = await tools.handle('move_folder', { spaceId: 'S', folderId: 'A', parentId: 'A' })
    assert(!self.ok, 'moving a folder into itself should fail')
    assert(self.error.message.includes('descendant'), 'self-move should mention descendants')

    const intoDescendant = await tools.handle('move_folder', { spaceId: 'S', folderId: 'A', parentId: 'C' })
    assert(!intoDescendant.ok, 'moving a folder into its descendant should fail')
    assert(intoDescendant.error.message.includes('descendant'), 'descendant move should mention descendants')

    assert(!dispatcher.calls.some((c) => c.method === 'folders.update'), 'cyclic moves must not reach the core')

    const okMove = await tools.handle('move_folder', { spaceId: 'S', folderId: 'C', parentId: 'A' })
    assert(okMove.ok, 'a valid move should succeed')
    assert(
      dispatcher.calls.some(
        (c) => c.method === 'folders.update' && c.params.folderId === 'C' && c.params.parentId === 'A'
      ),
      'valid move should reach folders.update'
    )
  }

  console.log('PASS')
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
