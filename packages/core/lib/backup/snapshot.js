'use strict'

// Read the live state of the enabled spaces from the core and turn it
// into a tree of repo files (pure of any Git/network concern).
//
// Output (per file): { repoPath, logical, sha, kind: 'note'|'attachment', read(): Promise<Buffer> }
// plus the manifest-ready snapshot. Nothing here logs names or contents.

const b4a = require('b4a')
const reader = require('../reader')
const { buildSpacePaths, allocateSpaceDirs, attachmentExt, ATTACHMENTS_DIR } = require('./paths')
const { toBackupMarkdown } = require('./markdown')
const { sha256Hex } = require('./manifest')

const MB = 1024 * 1024

// manifest timestamps keep milliseconds (merge-restore compares them)
function fullIso(ts) {
  return Number.isFinite(ts) ? new Date(ts).toISOString() : null
}

// Which spaces to back up. Shared spaces only when this person is an admin.
async function resolveSpaces(core, spaceIds) {
  const all = await core.listSpaces()
  const wanted = new Set(spaceIds)
  const included = []
  const warnings = []
  for (const s of all) {
    if (!wanted.has(s.spaceId)) continue
    if (s.kind === 'shared' && s.role !== 'admin') {
      warnings.push({ code: 'NOT_ADMIN', spaceId: s.spaceId })
      continue
    }
    included.push(s)
  }
  return { included, warnings }
}

function liveFolders(folders) {
  const byId = new Map(folders.map((f) => [f.folderId, f]))
  const memo = new Map()
  const live = (f) => {
    if (memo.has(f.folderId)) return memo.get(f.folderId)
    memo.set(f.folderId, false) // cycle guard
    let ok = !f.deleted
    if (ok && f.parentId) {
      const p = byId.get(f.parentId)
      ok = !!p && live(p)
    }
    memo.set(f.folderId, ok)
    return ok
  }
  return folders.filter(live)
}

// layout: { mode: 'encrypted'|'readable', hideNames: bool }
async function buildSnapshot(core, { spaceIds, attachmentLimitBytes, layout }) {
  const { included, warnings } = await resolveSpaces(core, spaceIds)
  const encrypted = layout.mode === 'encrypted'
  const suffix = encrypted ? '.enc' : ''
  const spaceDirs = allocateSpaceDirs(included.map((s) => ({ id: s.spaceId, name: s.name })))

  const files = new Map() // repoPath -> file descriptor
  const spaces = []
  const skipped = []

  for (const s of included) {
    const space = core._getSpace(s.spaceId)
    const view = space.view
    const rawFolders = await reader.listFolders(view)
    const folders = liveFolders(rawFolders)
    const liveIds = new Set(folders.map((f) => f.folderId))
    const rawNotes = await reader.listNotes(view)
    const notes = rawNotes.filter((n) => !n.deleted && liveIds.has(n.folderId))
    const dir = spaceDirs.get(s.spaceId)
    const shortId = s.spaceId.slice(0, 8)
    const paths = buildSpacePaths(dir, folders, notes)

    const folderEntries = folders.map((f) => ({
      id: f.folderId,
      parentId: f.parentId || null,
      name: f.name,
      order: f.order,
      icon: f.icon || null,
      color: f.color || null,
      sort: f.sort || null,
      view: f.view || null
    }))

    const noteEntries = []
    for (const n of notes) {
      // text only: core.noteGet would also re-load the Yjs doc to encode its state
      const body = await reader.getNoteText(view, n.noteId)
      const markdown = toBackupMarkdown({
        noteId: n.noteId,
        createdAt: n.createdAt,
        updatedAt: n.updatedAt,
        pinned: n.pinned,
        favorite: n.favorite,
        body
      })
      const bytes = b4a.from(markdown)
      const logical = paths.notePaths.get(n.noteId)
      const repoPath = layout.hideNames ? 'data/' + shortId + '/' + n.noteId + suffix : logical + suffix
      const sha = sha256Hex(bytes)
      files.set(repoPath, { repoPath, kind: 'note', sha, size: bytes.byteLength, read: async () => bytes })
      noteEntries.push({
        id: n.noteId,
        folderId: n.folderId,
        name: n.name,
        order: n.order,
        path: logical,
        file: repoPath,
        pinned: !!n.pinned,
        favorite: !!n.favorite,
        color: n.color || null,
        icon: n.icon || null,
        created: fullIso(n.createdAt),
        updated: fullIso(n.updatedAt),
        sha256: sha
      })
    }

    const attEntries = []
    const atts = (await reader.listAttachments(view)).filter((a) => !a.deleted)
    atts.sort((a, b) => (a.hash < b.hash ? -1 : 1))
    for (const a of atts) {
      const ext = attachmentExt(a.name)
      const logical = paths.attachmentsDir + '/' + a.hash + ext
      const repoPath = layout.hideNames ? 'data/' + shortId + '/a/' + a.hash + suffix : logical + suffix
      const tooBig = a.size > attachmentLimitBytes
      attEntries.push({
        hash: a.hash,
        path: logical,
        file: tooBig ? null : repoPath,
        name: a.name,
        mime: a.mime,
        size: a.size,
        stored: a.stored || 'raw',
        width: a.w ?? null,
        height: a.h ?? null,
        duration: a.duration ?? null,
        skipped: tooBig
      })
      if (tooBig) {
        skipped.push({ spaceId: s.spaceId, hash: a.hash, name: a.name, size: a.size, reason: 'too-large' })
        continue
      }
      files.set(repoPath, {
        repoPath,
        kind: 'attachment',
        sha: 'att:' + a.hash + ':' + a.size,
        size: a.size,
        read: async () => {
          const got = await core.attachmentGet({ spaceId: s.spaceId, hash: a.hash })
          return b4a.from(got.data, 'base64')
        }
      })
    }

    const smart = (await reader.listSmart(view)).map((x) => ({
      id: x.smartId,
      name: x.name,
      query: x.query,
      icon: x.icon || null,
      order: x.order || null
    }))

    spaces.push({
      id: s.spaceId,
      name: s.name,
      kind: s.kind,
      dir,
      folders: folderEntries,
      notes: noteEntries,
      attachments: attEntries,
      smartFolders: smart
    })
  }

  // Personal-space level data (settings/themes/snippets) come from the Personal space.
  let settings = []
  let themes = []
  let snippets = []
  for (const s of await core.listSpaces()) {
    if (s.kind !== 'personal') continue
    const view = core._getSpace(s.spaceId).view
    settings = await reader.listSettings(view)
    themes = (await reader.listThemes(view)).map((t) => (t && t.theme ? { id: t.themeId, ...t.theme } : t))
    snippets = (await reader.listSnippets(view)).map((x) => ({
      id: x.snippetId,
      name: x.name,
      css: x.css,
      enabled: x.enabled
    }))
    break
  }

  return {
    spaces,
    files,
    skipped,
    warnings,
    settings,
    themes,
    snippets,
    attachmentsDirName: ATTACHMENTS_DIR,
    limitMB: attachmentLimitBytes / MB
  }
}

module.exports = { buildSnapshot, resolveSpaces, liveFolders }
