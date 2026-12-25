const Y = require('yjs')
const b4a = require('b4a')
const { deflateSync } = require('fflate/browser')
const { inflateCapped } = require('./inflate')
const { PeerNotesError } = require('./errors')
const C = require('./constants')
const K = require('./keys')
const { excerptOf } = require('./excerpt')
const { compareFolders } = require('./order')

// Read models over a space's Hyperbee view (never write). Note bodies are
// Yjs docs with a Text('md'); "merge on read" is the fallback
// until log trimming lands.

async function getValue(view, key) {
  const node = await view.get(key)
  return node === null ? null : node.value
}

async function getMeta(view) {
  return getValue(view, K.META)
}

async function getDigest(view) {
  return (await getValue(view, K.DIGEST)) || { count: 0, hash: '0'.repeat(32) }
}

async function listPersons(view) {
  const out = []
  for await (const { value } of view.createReadStream(K.prefixRange('person/'))) {
    out.push(value)
  }
  return out
}

async function listDevices(view) {
  const out = []
  for await (const { value } of view.createReadStream(K.prefixRange('device/'))) {
    out.push(value)
  }
  return out
}

async function getPerson(view, personId) {
  return getValue(view, K.person(personId))
}

async function getDevice(view, writer) {
  return getValue(view, K.device(writer))
}

async function listFolders(view) {
  const out = []
  for await (const { value } of view.createReadStream(K.prefixRange('folder/'))) {
    out.push(value)
  }
  return out
}

// Walk only view records: safe during apply and independent of local state.
async function isUnderDeleted(view, folderId) {
  const seen = new Set()
  while (folderId !== null && folderId !== undefined) {
    if (seen.has(folderId)) return true
    seen.add(folderId)
    const folder = await getFolder(view, folderId)
    if (!folder || folder.deleted) return true
    folderId = folder.parentId
  }
  return false
}

async function effectiveFolders(view) {
  const folders = await listFolders(view)
  const byId = new Map(folders.map((f) => [f.folderId, f]))
  const deleted = new Map()
  function hidden(id, path = new Set()) {
    if (id === null) return false
    if (deleted.has(id)) return deleted.get(id)
    const f = byId.get(id)
    if (!f || f.deleted || path.has(id)) return true
    path.add(id)
    const result = hidden(f.parentId, path)
    deleted.set(id, result)
    return result
  }
  return folders.filter((f) => !hidden(f.folderId)).sort(compareFolders)
}

async function getFolder(view, folderId) {
  return getValue(view, K.folder(folderId))
}

const noteRecords = new WeakMap() // view -> promise of the last readNoteRecords result

// All note records in key order. `last` is an earlier result for the same view: only what
// changed since then is read. A new fork means blocks were rewritten, so everything is read.
async function readNoteRecords(view, last) {
  const { version } = view
  const fork = view.core?.fork
  const range = K.prefixRange('note/')
  if (last && last.fork === fork && last.version <= version) {
    if (last.version === version) return last
    let records = new Map(last.records)
    let added = false
    for await (const { left, right } of view.createDiffStream(last.version, range)) {
      if (left) {
        if (!records.has(left.key)) added = true
        records.set(left.key, left.value)
      } else records.delete(right.key)
    }
    if (added) records = new Map([...records].sort(([a], [b]) => (a < b ? -1 : 1)))
    return { version, fork, records }
  }
  const records = new Map()
  for await (const { key, value } of view.createReadStream(range)) records.set(key, value)
  return { version, fork, records }
}

async function noteListing(view) {
  const live = new Set((await effectiveFolders(view)).map((f) => f.folderId))
  // Chained, so calls at the same version share one read.
  const read = (noteRecords.get(view) || Promise.resolve(null))
    .catch(() => null)
    .then((last) => readNoteRecords(view, last))
  noteRecords.set(view, read)
  const { records } = await read
  return { live, records }
}

async function listNotes(view) {
  const { live, records } = await noteListing(view)
  // Copies: the records are shared between calls.
  return Array.from(records.values(), (note) => ({ ...note, deleted: note.deleted || !live.has(note.folderId) }))
}

// The list RPC omits hidden subtrees, but keeps individually trashed notes.
async function visibleFolderNotes(view, folderId) {
  const { live, records } = await noteListing(view)
  const out = []
  for (const note of records.values()) {
    if ((folderId && note.folderId !== folderId) || !live.has(note.folderId)) continue
    out.push({ ...note, excerpt: note.excerpt || '' })
  }
  return out
}

// Keep the first spelling in key order. The UI sorts in the user's locale.
async function noteTitles(view) {
  const { live, records } = await noteListing(view)
  const titles = new Map()
  for (const note of records.values()) {
    if (note.deleted || !live.has(note.folderId)) continue
    const name = (note.name || '').trim()
    const key = name.toLowerCase()
    if (name && !titles.has(key)) titles.set(key, name)
  }
  return [...titles.values()]
}

async function getNote(view, noteId) {
  return getValue(view, K.note(noteId))
}

// Load the compacted state, falling back to legacy yu records (null when none).
async function loadNoteDoc(view, noteId) {
  const state = await getValue(view, K.ys(noteId))
  if (state) {
    let bytes = b4a.from(state.update, 'base64')
    if (state.z) bytes = inflateCapped(bytes, C.MAX_NOTE_TOTAL_INFLATED)
    if (bytes.length > C.MAX_NOTE_TOTAL_INFLATED)
      throw new PeerNotesError('NOTE_TOO_LARGE', 'Note exceeds the size limit')
    const doc = new Y.Doc({ gc: true })
    Y.applyUpdate(doc, bytes)
    return doc
  }
  const updates = []
  let total = 0
  for await (const { value } of view.createReadStream(K.prefixRange('yu/' + noteId + '/'))) {
    let bytes = b4a.from(value.update, 'base64')
    if (value.z) bytes = b4a.from(inflateCapped(bytes, C.MAX_NOTE_UPDATE_INFLATED))
    total += bytes.length
    if (total > C.MAX_NOTE_TOTAL_INFLATED) throw new PeerNotesError('NOTE_TOO_LARGE', 'Note exceeds the size limit')
    updates.push(bytes)
  }
  if (updates.length === 0) return null
  const doc = new Y.Doc({ gc: true })
  Y.applyUpdate(doc, Y.mergeUpdates(updates))
  return doc
}

async function getNoteText(view, noteId) {
  const doc = await loadNoteDoc(view, noteId)
  return doc ? doc.getText('md').toString() : ''
}

// Base64 of the full merged Yjs state for a note ('' when it has no updates).
async function getNoteYdoc(view, noteId) {
  const doc = await loadNoteDoc(view, noteId)
  return doc ? b4a.toString(Y.encodeStateAsUpdate(doc), 'base64') : ''
}

// Version records live at ver/<noteId>/<ts16>/<eventId>; value is
// { label, text (base64 deflate of the Markdown), writer, author }.
function parseVerKey(key) {
  const parts = String(key).split('/')
  return { createdAt: parseInt(parts[2], 16), versionId: parts[3] }
}

// kind is derived from existing event fields so the wire schema is unchanged:
// author ai -> 'ai', author restore -> 'restore', a label -> 'named', else 'auto'.
function versionKind(value) {
  if (value.author === 'ai') return 'ai'
  if (value.author === 'restore') return 'restore'
  if (value.label !== null && value.label !== undefined) return 'named'
  return 'auto'
}

function encodeVersionText(text) {
  return b4a.toString(b4a.from(deflateSync(b4a.from(typeof text === 'string' ? text : ''))), 'base64')
}

function decodeVersionBytes(value) {
  try {
    return b4a.from(inflateCapped(b4a.from(value.text, 'base64'), C.MAX_VERSION_INFLATED))
  } catch (err) {
    if (err && err.code === 'NOTE_TOO_LARGE') throw err
    return null
  }
}

function decodeVersionText(value) {
  const bytes = decodeVersionBytes(value)
  return bytes ? b4a.toString(bytes) : null
}

function versionHeader(key, value, devices) {
  const { createdAt, versionId } = parseVerKey(key)
  const dev = devices ? devices.get(value.writer) : null
  return {
    versionId,
    createdAt,
    deviceId: value.writer,
    deviceName: dev ? dev.label || '' : '',
    kind: versionKind(value),
    label: value.label === undefined ? null : value.label
  }
}

function versionMeta(key, value, devices) {
  let bytes = null
  try {
    bytes = decodeVersionBytes(value)
  } catch (err) {
    if (!err || err.code !== 'NOTE_TOO_LARGE') throw err
  }
  return { ...versionHeader(key, value, devices), size: bytes ? bytes.length : 0 }
}

// Note Info needs only the edges of the index. Reverse key order matches
// listVersions, including the event ID tie-breaker. Never inflate snapshots here.
async function historySummary(view, noteId) {
  const devices = new Map((await listDevices(view)).map((d) => [d.writer, d]))
  const range = K.prefixRange('ver/' + noteId + '/')
  const recent = []
  for await (const { key, value } of view.createReadStream(range, { reverse: true, limit: 3 })) {
    recent.push(versionHeader(key, value, devices))
  }
  let oldestCreatedAt = recent.length ? recent[recent.length - 1].createdAt : null
  if (recent.length === 3) {
    for await (const { key } of view.createReadStream(range, { limit: 1 })) {
      oldestCreatedAt = parseVerKey(key).createdAt
    }
  }
  return { recent, oldestCreatedAt }
}

// All versions of a note, newest first (no text).
async function listVersions(view, noteId) {
  const devices = new Map((await listDevices(view)).map((d) => [d.writer, d]))
  const out = []
  for await (const { key, value } of view.createReadStream(K.prefixRange('ver/' + noteId + '/'))) {
    out.push({ ...value, noteId, ...versionMeta(key, value, devices) })
  }
  out.sort((a, b) => (a.createdAt !== b.createdAt ? b.createdAt - a.createdAt : a.versionId < b.versionId ? 1 : -1))
  return out
}

// One version with its text, or null.
async function getVersion(view, noteId, versionId) {
  const devices = new Map((await listDevices(view)).map((d) => [d.writer, d]))
  for await (const { key, value } of view.createReadStream(K.prefixRange('ver/' + noteId + '/'))) {
    if (parseVerKey(key).versionId !== versionId) continue
    const text = decodeVersionText(value)
    return { noteId, ...versionMeta(key, value, devices), text: text === null ? '' : text }
  }
  return null
}

// The newest version record of a note ({ createdAt, value }) or null.
async function latestVersion(view, noteId) {
  for await (const { key, value } of view.createReadStream(K.prefixRange('ver/' + noteId + '/'), {
    reverse: true,
    limit: 1
  })) {
    return { createdAt: parseVerKey(key).createdAt, value }
  }
  return null
}

async function listAttachments(view) {
  const out = []
  for await (const { value } of view.createReadStream(K.prefixRange('att/'))) {
    out.push(value)
  }
  return out
}

async function attachmentMetadata(view) {
  const out = []
  for await (const { value } of view.createReadStream(K.prefixRange('att/'))) {
    if (value.deleted) continue
    const { hash, name, mime, size } = value
    out.push({ hash, name, mime, size })
  }
  return out
}

async function getAttachment(view, hash) {
  return getValue(view, K.att(hash))
}

async function getSetting(view, key) {
  return getValue(view, K.settings(key))
}

async function listSettings(view) {
  const out = []
  for await (const { value } of view.createReadStream(K.prefixRange('settings/'))) {
    out.push(value)
  }
  return out
}

async function listThemes(view) {
  const out = []
  for await (const { value } of view.createReadStream(K.prefixRange('theme/'))) {
    out.push(value)
  }
  return out
}

async function listSnippets(view) {
  const out = []
  for await (const { value } of view.createReadStream(K.prefixRange('snippet/'))) {
    out.push(value)
  }
  return out
}

async function listSmart(view) {
  const out = []
  for await (const { value } of view.createReadStream(K.prefixRange('smart/'))) {
    out.push(value)
  }
  return out
}

async function listKeyEntries(view) {
  const out = []
  for await (const { value } of view.createReadStream(K.prefixRange('keys/'))) {
    out.push(value)
  }
  return out
}

async function listKeys(view) {
  return (await listKeyEntries(view)).filter((k) => !k.removed)
}

// tombstones ({ spaceId, ts }) of spaces the account has left or deleted
async function listRemovedKeys(view) {
  return (await listKeyEntries(view)).filter((k) => k.removed)
}

async function listRequests(view) {
  const out = []
  for await (const { value } of view.createReadStream(K.prefixRange('req/'))) {
    out.push(value)
  }
  return out
}

// ---- backlink index ------------------------------------------------------

const backlinkIndexes = new Map() // spaceId -> { notes: Map<noteId, entry>, stale, ready }

function normalizeBacklinkTarget(s) {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036F]/g, '')
    .toLowerCase()
}

const FENCE_RE = /^(\s{0,3})(`{3,}|~{3,})/
const WIKILINK_RE = /!?\[\[([^[\]]+)\]\]/g

function extractWikilinkTargets(text) {
  const lines = text.split(/\r?\n/)
  let fence = null
  const kept = []
  for (const line of lines) {
    const m = FENCE_RE.exec(line)
    if (m) {
      const ch = m[2][0]
      if (fence === null) fence = ch
      else if (fence === ch) fence = null
      continue
    }
    if (fence === null) kept.push(line)
  }
  const targets = new Set()
  for (const m of kept.join('\n').matchAll(WIKILINK_RE)) {
    const target = m[1].split(/[#|]/, 1)[0].trim()
    if (target) targets.add(target)
  }
  return [...targets]
}

// Every text write bumps seq; the excerpt depends on the name.
function backlinkSig(note) {
  return JSON.stringify([note.seq, note.updatedAt, note.updatedBy, note.name])
}

// Re-read only the notes whose record changed since the last refresh, and the live ones: their
// text can be ahead of or behind the record, so what was read is never kept.
async function refreshBacklinkIndex(index, view, loadText, isLive) {
  const notes = new Map()
  for (const note of await listNotes(view)) {
    if (note.deleted) continue
    const sig = isLive(note.noteId) ? null : backlinkSig(note)
    const known = index.notes.get(note.noteId)
    if (sig !== null && known && known.sig === sig) {
      notes.set(note.noteId, { ...known, folderId: note.folderId })
      continue
    }
    let text = ''
    try {
      text = await loadText(note.noteId)
    } catch (err) {
      if (!err || err.code !== 'NOTE_TOO_LARGE') throw err
    }
    const targets = new Set(extractWikilinkTargets(text).map(normalizeBacklinkTarget))
    notes.set(note.noteId, {
      sig,
      name: note.name,
      folderId: note.folderId,
      targets,
      excerpt: targets.size ? excerptOf(text, note.name) : ''
    })
  }
  index.notes = notes
}

async function backlinksFor(view, spaceId, noteId, loadText = (id) => getNoteText(view, id), isLive = () => false) {
  const note = await getNote(view, noteId)
  if (!note || note.deleted || (await isUnderDeleted(view, note.folderId))) return []
  let index = backlinkIndexes.get(spaceId)
  if (!index) {
    index = { notes: new Map(), stale: true, ready: Promise.resolve() }
    backlinkIndexes.set(spaceId, index)
  }
  if (index.stale) {
    index.stale = false
    // Chained, so two refreshes never run on one index at the same time.
    index.ready = index.ready
      .catch(() => {})
      .then(() => refreshBacklinkIndex(index, view, loadText, isLive))
      .catch((err) => {
        index.stale = true
        throw err
      })
  }
  await index.ready
  const key = normalizeBacklinkTarget(note.name || '')
  const out = []
  for (const [id, { name, folderId, targets, excerpt }] of index.notes) {
    if (id !== noteId && targets.has(key)) out.push({ noteId: id, name, folderId, excerpt })
  }
  return out
}

// The space changed: the next backlinksFor re-reads the changed notes.
function invalidateBacklinksCache(spaceId) {
  const index = backlinkIndexes.get(spaceId)
  if (index) index.stale = true
}

// Forget the space: it was closed, or cached live text was discarded without a new note record.
function dropBacklinksCache(spaceId) {
  backlinkIndexes.delete(spaceId)
}

module.exports = {
  getMeta,
  getDigest,
  listPersons,
  listDevices,
  getPerson,
  getDevice,
  listFolders,
  effectiveFolders,
  isUnderDeleted,
  getFolder,
  listNotes,
  visibleFolderNotes,
  noteTitles,
  getNote,
  loadNoteDoc,
  getNoteText,
  getNoteYdoc,
  listVersions,
  historySummary,
  getVersion,
  latestVersion,
  encodeVersionText,
  decodeVersionText,
  listAttachments,
  attachmentMetadata,
  getAttachment,
  getSetting,
  listSettings,
  listThemes,
  listSnippets,
  listSmart,
  listKeys,
  listRemovedKeys,
  listRequests,
  backlinksFor,
  invalidateBacklinksCache,
  dropBacklinksCache
}
