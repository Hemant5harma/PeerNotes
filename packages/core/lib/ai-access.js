'use strict'

// Account exclusions are individual Personal settings. Concurrent marks on
// different items must never overwrite one another. Never trust note metadata,
// front matter, an assistant's name, or a caller-supplied ancestor chain.
const reader = require('./reader')
const K = require('./keys')
const { PeerNotesError } = require('./errors')
const { isHex, newId } = require('./ids')
const { HEADER, isInk } = require('./ink')
const { validateParams } = require('./params')

function unavailable() {
  throw new PeerNotesError('NOT_FOUND', 'Item unavailable')
}

async function personalSpace(core) {
  const personal = await core.account.resolvePersonal()
  if (!personal || personal.closing || personal.interrupted || core.account.data.restore) unavailable()
  return personal
}

function prefix(spaceId) {
  return 'ai.private.' + spaceId + '.'
}

async function exclusions(personal, spaceId) {
  const key = prefix(spaceId)
  const hidden = { note: new Set(), folder: new Set() }
  for await (const { value: entry } of personal.view.createReadStream(K.prefixRange(K.settings(key)))) {
    const [kind, id, extra] = entry.key.slice(key.length).split('.')
    if (!['note', 'folder'].includes(kind) || !isHex(id, 32) || extra !== undefined || typeof entry.value !== 'boolean')
      unavailable()
    if (entry.value) hidden[kind].add(id)
  }
  return hidden
}

async function mark(core, { spaceId, kind, id, private: value }) {
  const personal = await personalSpace(core)
  const space = core._getSpace(spaceId)
  const item =
    kind === 'note'
      ? await reader.getNote(space.view, id)
      : kind === 'folder'
        ? await reader.getFolder(space.view, id)
        : null
  if (!item || item.deleted || typeof value !== 'boolean') unavailable()
  const key = prefix(spaceId) + kind + '.' + id
  await personal.write('settings.put', { key, value })
  if ((await reader.getSetting(personal.view, key))?.value !== value) unavailable()
  return {}
}

// A location inherits the closest rule, but a private ancestor always wins.
// Missing parents, deleted folders and cycles are absent from effectiveFolders.
async function scope(core, spaceId, grant, includeNotes = true) {
  const space = core._getSpace(spaceId)
  const personal = await personalSpace(core)
  const version = [space.view.version, space.view.core?.fork, personal.view.version, personal.view.core?.fork]
  const [hidden, folders, records, spaces] = await Promise.all([
    exclusions(personal, spaceId),
    reader.effectiveFolders(space.view),
    includeNotes ? reader.listNotes(space.view) : [],
    core.listSpaces()
  ])
  const current = spaces.find((s) => s.spaceId === spaceId)
  if (!current || !['edit', 'viewer'].includes(current.access)) unavailable()
  const byId = new Map(folders.map((f) => [f.folderId, f]))
  const levels = new Map()
  const blocked = new Set()
  for (const folder of folders) {
    let id = folder.folderId
    let level
    while (id !== null) {
      const f = byId.get(id)
      if (!f || hidden.folder.has(id)) {
        blocked.add(folder.folderId)
        break
      }
      if (level === undefined && Object.hasOwn(grant.folders || {}, id)) level = grant.folders[id]
      id = f.parentId
    }
    if (blocked.has(folder.folderId)) continue
    if (level === undefined) level = grant.level
    if (level === 'read' || level === 'write')
      levels.set(folder.folderId, level === 'write' && current.access === 'edit' ? 'write' : 'read')
  }
  const notes = records.filter((n) => !n.deleted && levels.has(n.folderId) && !hidden.note.has(n.noteId))
  function check() {
    if (
      core.account.data.restore ||
      space.closing ||
      space.interrupted ||
      personal.closing ||
      personal.interrupted ||
      core.spaces.get(spaceId) !== space ||
      core.account.personal() !== personal ||
      space.view.version !== version[0] ||
      space.view.core?.fork !== version[1] ||
      personal.view.version !== version[2] ||
      personal.view.core?.fork !== version[3]
    )
      unavailable()
  }
  check()
  return { space, current, byId, levels, hidden, blocked, notes, check }
}

// Preserve an inherited exclusion when a person moves an item out of a
// private folder. Only an explicit action in PeerNotes can remove it.
async function preserveOnMove(core, spaceId, kind, id, destination) {
  const personal = await core.account.resolvePersonal()
  if (!personal) return
  const hidden = await exclusions(personal, spaceId)
  if (!hidden.folder.size || hidden[kind].has(id)) return
  const view = core._getSpace(spaceId).view
  const item = kind === 'folder' ? await reader.getFolder(view, id) : await reader.getNote(view, id)
  if (!item) return
  async function underPrivate(folder) {
    const seen = new Set()
    while (folder) {
      if (seen.has(folder)) unavailable()
      seen.add(folder)
      if (hidden.folder.has(folder)) return true
      folder = (await reader.getFolder(view, folder))?.parentId
    }
    return false
  }
  if ((await underPrivate(kind === 'folder' ? item.parentId : item.folderId)) && !(await underPrivate(destination)))
    await mark(core, { spaceId, kind, id, private: true })
}

// Imports and older editors can prepend front matter to an ink log.
// Keep the reserved header private even when displaced or from a newer version.
const inkRecord = (text) => typeof text === 'string' && /<!--\s*peernotes:ink:/i.test(text)

// No resolution of wiki links, deep links, embedded files or their labels.
// Hand only this projection to the model, never a raw record or Yjs state.
function mask(text) {
  if (inkRecord(text)) return 'Handwritten note'
  return String(text || '').replace(
    /!?\[\[[\s\S]*?(?:\]\]|$)|!?\[(?:\\.|[^\]\\\n])*\]\(\s*<?(?:peernotes:|attachment:)[^)]*(?:\)|$)|(?:peernotes|attachment):[^\s)]+/gi,
    '[link]'
  )
}

const all = { level: 'read' }
async function privacy(core, action, p, InkBook) {
  if (action === 'set') return mark(core, p)
  const view = await scope(core, p.spaceId, action === 'preview' ? p.grant : all, action !== 'list')
  if (action === 'list')
    return {
      notes: [...view.hidden.note],
      folders: [...view.hidden.folder],
      blockedFolders: [...view.blocked]
    }
  if (action === 'handwriting') {
    if (!view.notes.some((n) => n.noteId === p.noteId)) unavailable()
    const text = await savedInk(core, view, p.spaceId, p.noteId)
    view.check()
    return InkBook ? handwritingPage(text, p.pageNumber, InkBook) : { allowed: true }
  }
  if (action === 'writing') {
    const note = view.notes.find((n) => n.noteId === p.noteId)
    if (!note || mask(p.text) !== p.text || inkRecord(await reader.getNoteText(view.space.view, p.noteId)))
      unavailable()
    view.check()
    const folderIds = [...view.levels.keys()].filter((id) => {
      for (let f = view.byId.get(id); f; f = view.byId.get(f.parentId)) if (mask(f.name) !== f.name) return false
      return true
    })
    return { folderIds }
  }
  return tree(view)
}

function folderPath(view, id) {
  const names = []
  for (let folder = view.byId.get(id); folder; folder = view.byId.get(folder.parentId)) names.push(folder.name)
  return names.reverse().join(' › ')
}

function summary(n) {
  return { noteId: n.noteId, folderId: n.folderId, name: mask(n.name) }
}
function tree(view) {
  return {
    folders: [...view.levels].map(([folderId, access]) => {
      const f = view.byId.get(folderId)
      return { folderId, parentId: view.levels.has(f.parentId) ? f.parentId : null, name: mask(f.name), access }
    }),
    notes: view.notes.map(summary)
  }
}

async function savedInk(core, view, spaceId, noteId) {
  const text = await reader.getNoteText(view.space.view, noteId)
  if (!isInk(text) || text.length > 8 * 1024 * 1024) unavailable()
  // A queued erasure or undo can already be visible. Never expose stale ink.
  if (core.liveSync && core.cache.has(spaceId, noteId) && (await core.cache.text(spaceId, noteId)) !== text)
    unavailable()
  return text
}

// The real InkBook parser comes from the trusted desktop bundle. Keep its
// TypeScript dependency out of the Bare/mobile runtime. Bound the log before
// replay, since one small move can transform hundreds of long strokes.
function handwritingPage(text, pageNumber, InkBook) {
  if (!Number.isSafeInteger(pageNumber) || pageNumber < 1 || pageNumber > 1024) unavailable()
  const rows = text.slice(HEADER.length).split('\n', 16386)
  if (rows.at(-1) === '') rows.pop()
  if (rows.length > 16384) unavailable()
  let pages
  try {
    const samples = new Map()
    let pageCount = 1
    let remaining = 2_000_000
    for (const row of rows) {
      if (!row) continue
      if (row.length > 48000) unavailable()
      const action = JSON.parse(row)
      if (action.kind === 'page' && ++pageCount > 1024) unavailable()
      if (action.kind === 'draw' && !samples.has(action.id)) samples.set(action.id, action.points.length / 3)
      if (action.kind === 'move') {
        if (!Array.isArray(action.ids) || action.ids.length > 512) unavailable()
        for (const id of action.ids) remaining -= samples.get(id) || 0
        if (remaining < 0) unavailable()
      }
    }
    pages = new InkBook(text).visible
  } catch {
    unavailable()
  }
  const page = pages[pageNumber - 1]
  if (!page || page.strokes.size > 4096) unavailable()
  const strokes = []
  let count = 0
  for (const { color, width, marker, points } of page.strokes.values()) {
    count += points.length / 3
    if (count > 100000) unavailable()
    // Only these fields go to the renderer. No action IDs, extra metadata,
    // undo history, other pages, or raw note bodies cross the boundary.
    strokes.push({ color, width, marker, points })
  }
  return { pageNumber, pageCount: pages.length, paper: page.paper, strokes }
}

// In-process only. The connection and approval callback come from the
// authenticated transport. Neither can be supplied via JSON-RPC arguments.
async function assistant(core, tool, args, { permissions, approve, InkBook }) {
  const { spaceId, noteId } = args
  const handwriting = tool === 'read_handwriting_page'
  const allowed = (access) => access && (!handwriting || (access.client && access.allowHandwriting === true))
  if (
    handwriting &&
    (!InkBook || !Number.isSafeInteger(args.pageNumber) || args.pageNumber < 1 || args.pageNumber > 1024)
  )
    unavailable()
  const getView = async () => {
    const access = permissions()
    if (!allowed(access)) unavailable()
    const grant = { level: access.spaces[spaceId], folders: access.folders?.[spaceId] }
    if (
      !['read', 'write'].includes(grant.level) &&
      !Object.values(grant.folders || {}).some((x) => x === 'read' || x === 'write')
    )
      unavailable()
    const view = await scope(core, spaceId, grant)
    const active = () => {
      const now = permissions()
      if (!allowed(now) || now.spaces[spaceId] !== grant.level || now.folders?.[spaceId] !== grant.folders)
        unavailable()
      view.check()
    }
    active()
    return { ...view, active, access }
  }
  if (tool === 'list_spaces') {
    const access = permissions()
    if (!access) unavailable()
    const valid = []
    for (const s of await core.listSpaces()) {
      if (!['edit', 'viewer'].includes(s.access)) continue
      const level = access.spaces[s.spaceId]
      const folders = access.folders?.[s.spaceId]
      if ((!level || level === 'off') && !folders) continue
      const v = await scope(core, s.spaceId, { level, folders }, false)
      if (v.levels.size)
        valid.push({ view: v, level, folders, value: { spaceId: s.spaceId, name: mask(v.current.name) } })
    }
    const now = permissions()
    if (!now) unavailable()
    return valid.map(({ view, value, level, folders }) => {
      if (now.spaces[value.spaceId] !== level || now.folders?.[value.spaceId] !== folders) unavailable()
      view.check()
      const dest = now.destination
      if (dest?.spaceId === value.spaceId && view.levels.get(dest.folderId) === 'write')
        value.defaultFolderId = dest.folderId
      return value
    })
  }
  if (!isHex(spaceId, 64)) unavailable()
  const view = await getView()
  if (tool === 'get_tree' || tool === 'list_folder') {
    const result = tree(view)
    if (tool === 'list_folder') {
      if (args.folderId && !view.levels.has(args.folderId)) unavailable()
      result.folders = result.folders.filter((f) => f.parentId === (args.folderId || null))
      result.notes = result.notes.filter((n) => n.folderId === args.folderId)
    }
    view.active()
    return result
  }
  if (tool === 'search_notes' || tool === 'list_recent') {
    const found = []
    const limit = tool === 'search_notes' ? 50 : Math.min(args.limit || 10, 50)
    const terms = tool === 'search_notes' ? args.query.toLowerCase().trim().split(/\s+/) : []
    for (const n of view.notes.sort((a, b) => b.updatedAt - a.updatedAt)) {
      const result = summary(n)
      if (terms.length) {
        const body = mask(await reader.getNoteText(view.space.view, n.noteId))
        const text = (result.name + '\n' + body).toLowerCase()
        if (!terms.every((t) => text.includes(t))) continue
        result.excerpt = body.slice(0, 160)
      }
      found.push(result)
      if (found.length >= limit) break
    }
    view.active()
    return found
  }
  const create = tool === 'create_note'
  if (!create && !handwriting && !['read_note', 'append_to_note', 'update_note'].includes(tool)) unavailable()
  const note = create ? null : view.notes.find((n) => n.noteId === noteId)
  if (!create && !note) unavailable()
  if (handwriting) {
    const text = await savedInk(core, view, spaceId, noteId)
    view.active()
    return handwritingPage(text, args.pageNumber, InkBook)
  }
  const previous = note ? await reader.getNoteText(view.space.view, noteId) : ''
  view.active()
  if (tool === 'read_note') return { ...summary(note), body: mask(previous) }
  // Appending Markdown would leave the header intact but corrupt the stroke log.
  if (inkRecord(previous)) unavailable()
  if (create && args.folderId !== undefined && !isHex(args.folderId, 32)) unavailable()
  const destination = view.access.destination
  const folderId = create ? args.folderId || (destination?.spaceId === spaceId && destination.folderId) : note.folderId
  if (!folderId) throw new PeerNotesError('DESTINATION_REQUIRED', 'Choose a writable folder from get_tree.')
  const folder = view.byId.get(folderId)
  if (!folder || view.levels.get(folderId) !== 'write') unavailable()
  if (tool === 'update_note' && previous !== mask(previous))
    throw new PeerNotesError('CONFLICT', 'Use append or edit this note in PeerNotes to preserve hidden links.')
  const folderName = folderPath(view, folderId)
  const name = create ? args.name : note.name
  const text =
    tool === 'append_to_note' ? previous + (previous && !previous.endsWith('\n') ? '\n' : '') + args.text : args.body
  const data = { spaceId, folderId, name, text, noteId }
  validateParams(create ? 'notes.createText' : 'notes.updateText', data)
  if (inkRecord(text)) unavailable()
  if (
    view.access.askBeforeEachWrite !== false &&
    (!approve ||
      !(await approve({
        tool,
        spaceId,
        spaceName: view.current.name,
        client: view.access.client,
        folderName,
        name,
        previous,
        text
      })))
  )
    throw new PeerNotesError('APPROVAL_DENIED', 'Change declined.')
  async function recheck() {
    const next = await getView()
    const target = next.byId.get(folderId)
    const record = note && next.notes.find((n) => n.noteId === noteId)
    if (
      next.space !== view.space ||
      next.current.name !== view.current.name ||
      next.levels.get(folderId) !== 'write' ||
      folderPath(next, folderId) !== folderName ||
      (create &&
        !args.folderId &&
        (next.access.destination?.spaceId !== spaceId || next.access.destination?.folderId !== folderId)) ||
      target?.name !== folder.name ||
      target?.parentId !== folder.parentId ||
      (note && (!record || record.folderId !== folderId || record.name !== name || record.seq !== note.seq))
    )
      unavailable()
    next.active()
    return true
  }
  await recheck()
  if (create)
    return core._createNote(
      view.space,
      newId(),
      { folderId, name, update: core._textToUpdate(text), author: 'ai', beforeAppend: recheck },
      true
    )
  return core.noteUpdateText({
    spaceId,
    noteId,
    text,
    author: 'ai',
    label: 'Edited by AI (MCP)',
    expectedText: previous,
    beforeAppend: recheck
  })
}

module.exports = { assistant, privacy, preserveOnMove }
