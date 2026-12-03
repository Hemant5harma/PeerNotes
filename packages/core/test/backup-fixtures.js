'use strict'

// Shared fixtures for the Git backup integration tests.

const b4a = require('b4a')
const crypto = require('crypto')
const reader = require('../lib/reader')

const MB = 1024 * 1024
const TOKEN = 'ghp_TESTTOKEN_do_not_leak_123456'

async function chain(core, spaceId, depth, prefix) {
  const ids = []
  let parentId = null
  for (let i = 1; i <= depth; i++) {
    const r = await core.folderCreate({ spaceId, parentId, name: prefix + i, order: 'a' + i })
    ids.push(r.folderId)
    parentId = r.folderId
  }
  return ids
}

async function fill(core, spaceId, folderIds, count, tag) {
  const noteIds = []
  for (let i = 0; i < count; i++) {
    const folderId = folderIds[i % folderIds.length]
    const text =
      (i % 7 === 0 ? '---\nstatus: active\ntags: [work/planning]\n---\n' : '') +
      '# ' +
      tag +
      ' ' +
      i +
      '\n\nSECRET-BODY-MARKER ' +
      tag +
      ' ' +
      i +
      ' [[Other]] ![[a.png]]\n'
    const r = await core.noteCreateText({ spaceId, folderId, name: tag + ' note ' + i, order: 'a' + (i % 9), text })
    noteIds.push(r.noteId)
  }
  return noteIds
}

async function addAtt(core, spaceId, name, bytes, mime = 'image/webp') {
  const r = await core.attachmentPut({ spaceId, name, mime, data: b4a.toString(bytes, 'base64') })
  return r.hash
}

function rand(n, seed) {
  const out = Buffer.alloc(n)
  let x = (seed * 2654435761) >>> 0
  for (let i = 0; i < n; i++) {
    x = (x * 1664525 + 1013904223) >>> 0
    out[i] = x >>> 24
  }
  return out
}

function backupOpts(extra = {}) {
  return { backupOptions: { debounceMs: 50, retryDelaysMs: [20, 40, 80], ...extra } }
}

async function dump(core, spaceId) {
  const folders = (await core.foldersList({ spaceId }))
    .filter((f) => !f.deleted)
    .map((f) => [f.folderId, f.parentId, f.name, f.order, f.icon, f.color, f.sort, f.view])
    .sort()
  const notes = []
  for (const n of (await core.notesList({ spaceId })).filter((x) => !x.deleted)) {
    const full = await core.noteGet({ spaceId, noteId: n.noteId })
    notes.push([n.noteId, n.folderId, n.name, n.order, n.pinned, n.favorite, n.color, n.icon, full.body])
  }
  notes.sort()
  const atts = []
  for (const a of (await core.attachmentsList({ spaceId })).filter((x) => !x.deleted)) {
    const g = await core.attachmentGet({ spaceId, hash: a.hash })
    atts.push([
      a.hash,
      a.name,
      a.mime,
      a.size,
      crypto.createHash('sha256').update(Buffer.from(g.data, 'base64')).digest('hex')
    ])
  }
  atts.sort()
  const smart = (await reader.listSmart(core._getSpace(spaceId).view))
    .map((x) => [x.smartId, x.name, x.query, x.icon, x.order])
    .sort()
  return { folders, notes, atts, smart }
}

// 6-level folder chain, 12 notes (properties, pin, favorite, color, icon), smart folder, 2-3 attachments.
async function smallFixture(core, spaceId, tag = 'S', extra = {}) {
  const f = await chain(core, spaceId, 6, tag + 'F')
  await core.folderUpdate({ spaceId, folderId: f[0], icon: 'briefcase', color: 'blue', sort: 'manual', view: 'list' })
  const notes = await fill(core, spaceId, f, 12, tag)
  const space = core._getSpace(spaceId)
  await core.notePin({ spaceId, noteId: notes[0], pinned: true })
  await space.write('note.meta', { noteId: notes[1], favorite: true, color: 'red', icon: 'star' })
  const isPersonal = (await core.listSpaces()).find((x) => x.spaceId === spaceId).kind === 'personal'
  if (isPersonal)
    await space.write('smart.put', {
      smartId: tag.charCodeAt(0).toString(16).padStart(2, '0').repeat(16),
      name: 'Pinned ' + tag,
      query: 'is:pinned',
      icon: 'pin',
      order: 'a0'
    })
  const hashes = []
  hashes.push(await addAtt(core, spaceId, 'one.webp', rand(3000, 11)))
  hashes.push(await addAtt(core, spaceId, 'two.png', rand(5000, 12), 'image/png'))
  if (extra.big) hashes.push(await addAtt(core, spaceId, 'big.bin', rand(2 * MB, 13), 'application/octet-stream'))
  return { folders: f, notes, hashes }
}

async function backupNow(core, bare, setup) {
  await core.backup.setup({ repoUrl: bare, authKind: 'ssh', ...setup })
  return core.backup.now({})
}

module.exports = { MB, TOKEN, chain, fill, addAtt, rand, backupOpts, dump, smallFixture, backupNow }
