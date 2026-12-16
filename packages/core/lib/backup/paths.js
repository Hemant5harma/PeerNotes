'use strict'

// Path mapping. Pure functions.

const MAX_SEGMENT = 120
// eslint-disable-next-line no-control-regex -- Strip control characters from backup filenames.
const FORBIDDEN = /[/\\:*?"<>|\u0000-\u001f\u007f]/g
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
const ATTACHMENTS_DIR = '_attachments'
// Names that must never be produced as a top-level segment of the repo.
const ROOT_RESERVED = ['README.md', '.peernotes', '.git', 'data']

function truncateCodePoints(s, max) {
  const chars = Array.from(s)
  return chars.length <= max ? s : chars.slice(0, max).join('')
}

// Sanitize one path segment's base name (without extension).
function sanitizeSegment(name, fallback = '_') {
  let s = typeof name === 'string' ? name.normalize('NFC') : ''
  s = s.replace(FORBIDDEN, '_')
  s = truncateCodePoints(s, MAX_SEGMENT)
  s = s.replace(/[. ]+$/, '')
  s = s.replace(/^ +/, '')
  // a leading dot would create hidden files / collide with .git, .peernotes
  s = s.replace(/^\.+/, (m) => '_'.repeat(m.length))
  if (s === '') s = fallback
  // Windows reserves CON, NUL, ... with or without an extension
  const stem = s.split('.')[0]
  if (RESERVED.test(stem.trim())) s = stem + '_' + s.slice(stem.length)
  return s
}

// Allocates unique (case-insensitively) entry names within one directory.
class DirNames {
  constructor(reserved = []) {
    this.used = new Set(reserved.map((r) => r.toLowerCase()))
  }

  // base: sanitized stem; ext: '' or '.md'. Returns the allocated file/dir name.
  allocate(base, ext = '') {
    let n = 1
    for (;;) {
      const stem = n === 1 ? base : base + ' (' + n + ')'
      const full = stem + ext
      const key = full.toLowerCase()
      if (!this.used.has(key)) {
        this.used.add(key)
        return full
      }
      n++
    }
  }
}

function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

// Build the logical paths for one space.
//   folders: [{folderId,parentId,name}] (live only)
//   notes:   [{noteId,folderId,name,createdAt}] (live only)
// Returns { folderPaths: Map folderId->path, notePaths: Map noteId->path (with .md), attachmentsDir }.
// `spaceDir` must be allocated by the caller (see allocateSpaceDirs).
function buildSpacePaths(spaceDir, folders, notes) {
  const folderPaths = new Map()
  const notePaths = new Map()
  const childrenOf = new Map() // parentId|null -> { folders: [], notes: [] }
  const slot = (id) => {
    let s = childrenOf.get(id)
    if (!s) {
      s = { folders: [], notes: [] }
      childrenOf.set(id, s)
    }
    return s
  }
  const byId = new Map(folders.map((f) => [f.folderId, f]))
  for (const f of folders) {
    const parent = f.parentId && byId.has(f.parentId) ? f.parentId : null
    slot(parent).folders.push(f)
  }
  for (const n of notes) {
    if (!byId.has(n.folderId)) continue
    slot(n.folderId).notes.push(n)
  }
  // Stable order: folders by id; notes by created date, then id.
  const walk = (parentId, dirPath, names) => {
    const kids = childrenOf.get(parentId)
    if (!kids) return
    kids.folders.sort((a, b) => cmp(a.folderId, b.folderId))
    kids.notes.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || cmp(a.noteId, b.noteId))
    for (const f of kids.folders) {
      const name = names.allocate(sanitizeSegment(f.name, 'Folder'))
      const p = dirPath + '/' + name
      folderPaths.set(f.folderId, p)
      walk(f.folderId, p, new DirNames())
    }
    for (const n of kids.notes) {
      const name = names.allocate(sanitizeSegment(n.name, 'Untitled'), '.md')
      notePaths.set(n.noteId, dirPath + '/' + name)
    }
  }
  // Notes may not sit directly at the space root in the app, but the root also hosts _attachments.
  walk(null, spaceDir, new DirNames([ATTACHMENTS_DIR]))
  return { folderPaths, notePaths, attachmentsDir: spaceDir + '/' + ATTACHMENTS_DIR }
}

// Allocate top-level space directories; spaces: [{id, name, createdAt?}]. Stable by (createdAt, id).
function allocateSpaceDirs(spaces) {
  const names = new DirNames(ROOT_RESERVED)
  const out = new Map()
  const sorted = [...spaces].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || cmp(a.id, b.id))
  for (const s of sorted) out.set(s.id, names.allocate(sanitizeSegment(s.name, 'Space')))
  return out
}

// Extension for an attachment file from its original name (safe, short).
function attachmentExt(name) {
  const m = typeof name === 'string' ? name.match(/\.([A-Za-z0-9]{1,8})$/) : null
  return m ? '.' + m[1].toLowerCase() : '.bin'
}

// True when a repo-relative path is safe to use inside the working tree.
function isSafeRelPath(rel) {
  if (typeof rel !== 'string' || rel === '' || rel.startsWith('/') || rel.includes('\\') || /^[A-Za-z]:/.test(rel))
    return false
  // eslint-disable-next-line no-control-regex -- Reject control characters in restore paths.
  if (/[\u0000-\u001f]/.test(rel)) return false
  const parts = rel.split('/')
  return parts.every((p) => p !== '' && p !== '.' && p !== '..' && p.toLowerCase() !== '.git')
}

module.exports = {
  MAX_SEGMENT,
  ATTACHMENTS_DIR,
  sanitizeSegment,
  DirNames,
  buildSpacePaths,
  allocateSpaceDirs,
  attachmentExt,
  isSafeRelPath
}
