const b4a = require('b4a')
const reader = require('./reader')
const { PeerNotesError } = require('./errors')

// Storage screen data: aggregate counts plus a rough byte
// estimate for one space, computed purely from the read models (never writes).

// Rough per-record overhead folded into the estimate: each note carries its
// event-log entry + view records, and each saved version one more entry.
const NOTE_OVERHEAD_BYTES = 512
const VERSION_OVERHEAD_BYTES = 256

async function storageStats(core, spaceId) {
  const space = core.spaces.get(spaceId)
  if (!space) throw new PeerNotesError('NOT_FOUND', 'Space not found')
  const view = space.view

  const meta = await reader.getMeta(view)
  const folders = await reader.listFolders(view)
  const notes = (await reader.listNotes(view)).filter((n) => !n.deleted)

  // Straightforward (and intentionally not cached): one listVersions + one
  // body merge per live note. Expensive on big spaces; fine for the screen.
  let history = 0
  let bodyBytes = 0
  for (const note of notes) {
    history += (await reader.listVersions(view, note.noteId)).length
    try {
      bodyBytes += b4a.byteLength(await reader.getNoteText(view, note.noteId))
    } catch (err) {
      if (!err || err.code !== 'NOTE_TOO_LARGE') throw err
    }
  }

  const attachments = (await reader.listAttachments(view)).filter((a) => !a.deleted)
  let attachmentBytes = 0
  for (const att of attachments) attachmentBytes += att.size || 0

  const overhead = notes.length * NOTE_OVERHEAD_BYTES + history * VERSION_OVERHEAD_BYTES
  const estimatedBytes = bodyBytes + attachmentBytes + overhead

  return {
    spaceId,
    name: meta ? meta.name : null,
    kind: meta ? meta.kind : null,
    notes: notes.length,
    history,
    attachments: attachments.length,
    attachmentBytes,
    folders: folders.length,
    estimatedBytes
  }
}

module.exports = { storageStats }
