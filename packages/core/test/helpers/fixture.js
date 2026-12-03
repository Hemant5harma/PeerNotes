const b4a = require('b4a')
const Y = require('yjs')
const { PeerNotesError } = require('../../lib/errors')

// Scale fixture: seed a space with a nested folder tree and
// many notes through plain core calls, so perf/scale tests run against a
// realistic space instead of hand-built state.

function upd(t) {
  const d = new Y.Doc()
  d.getText('md').insert(0, t)
  return b4a.toString(Y.encodeStateAsUpdate(d), 'base64')
}

// Split `total` folders over up to 3 levels: ~10% roots, ~30% mid, rest leaves.
function levelCounts(total) {
  if (total <= 0) return { roots: 0, mid: 0, leaves: 0 }
  const roots = Math.min(total, Math.max(1, Math.ceil(total / 10)))
  const mid = Math.min(total - roots, Math.ceil((total * 3) / 10))
  return { roots, mid, leaves: total - roots - mid }
}

async function seedFixture(core, spaceId, { notes = 10000, folders = 2000, attachments = 0 } = {}) {
  const start = Date.now()

  const nFolders = Math.max(0, Math.floor(folders))
  const nNotes = Math.max(0, Math.floor(notes))
  const nAttachments = Math.max(0, Math.floor(attachments))

  if (!core.spaces.get(spaceId)) throw new PeerNotesError('NOT_FOUND', 'Space not found')
  // note.create requires an existing folderId, so notes need at least one.
  if (nNotes > 0 && nFolders < 1)
    throw new PeerNotesError('INVALID_INPUT', 'At least one folder is required to hold notes')

  // Folder tree: parents are always created before their children (parentId chains).
  const ids = []
  const { roots, mid, leaves } = levelCounts(nFolders)

  for (let i = 0; i < roots; i++) {
    const { folderId } = await core.folderCreate({ spaceId, parentId: null, name: 'Folder ' + i, order: 'a' + i })
    ids.push(folderId)
  }

  const rootIds = ids.slice()
  const midIds = []
  for (let i = 0; i < mid; i++) {
    const { folderId } = await core.folderCreate({
      spaceId,
      parentId: rootIds[i % rootIds.length],
      name: 'Folder ' + (roots + i),
      order: 'b' + i
    })
    midIds.push(folderId)
    ids.push(folderId)
  }

  const parentIds = midIds.length > 0 ? midIds : rootIds
  for (let i = 0; i < leaves; i++) {
    const { folderId } = await core.folderCreate({
      spaceId,
      parentId: parentIds[i % parentIds.length],
      name: 'Folder ' + (roots + mid + i),
      order: 'c' + i
    })
    ids.push(folderId)
  }

  // Notes spread round-robin across the folders.
  for (let i = 0; i < nNotes; i++) {
    await core.noteCreate({
      spaceId,
      folderId: ids[i % ids.length],
      name: 'Note ' + i,
      order: 'a' + i,
      update: upd('# Note ' + i + '\n\nbody ' + i + ' with some words to search')
    })
  }

  // Optional distinct-content attachments (no dedup between them).
  for (let i = 0; i < nAttachments; i++) {
    const data = b4a.toString(b4a.from('fixture attachment ' + i), 'base64')
    await core.attachmentPut({ spaceId, name: 'fixture-' + i + '.txt', mime: 'text/plain', data })
  }

  return { notes: nNotes, folders: nFolders, elapsedMs: Date.now() - start }
}

module.exports = { seedFixture }
