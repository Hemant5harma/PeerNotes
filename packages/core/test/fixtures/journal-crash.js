const SpacesCore = require('../../lib/core')
const Y = require('yjs')

process.once('message', async ({ storageDir, bootstrap }) => {
  try {
    const core = new SpacesCore({ storageDir, bootstrap, commitTiming: { idleMs: 60000, maxPendingMs: 120000 } })
    await core.open()
    const space = await core.createSharedSpace('Crash')
    const { folderId } = await core.folderCreate({ spaceId: space.id, name: 'F' })
    const { noteId } = await core.noteCreateText({ spaceId: space.id, folderId, name: 'N', text: '' })
    const params = { spaceId: space.id, noteId }
    const invite = await core.createInvite({ spaceId: space.id, role: 'editor' })
    process.send({ type: 'ready', params, invite: invite.invite })
    process.once('message', async () => {
      const doc = new Y.Doc()
      doc.getText('md').insert(0, 'survived abrupt kill')
      await core.noteUpdate({ ...params, update: Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64') })
      process.send({ type: 'saved', durableBody: (await core.noteGet(params)).body })
      // Deliberately remain alive: the parent kills us without close/suspend.
    })
  } catch (err) {
    process.send({ type: 'error', message: err.stack })
    process.exitCode = 1
  }
})
