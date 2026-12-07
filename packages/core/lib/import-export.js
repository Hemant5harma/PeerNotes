const Y = require('yjs')
const b4a = require('b4a')
const path = require('#path')
const { findFrontMatter, FRONT_MATTER_KEY_RE } = require('./front-matter.mjs')
const reader = require('./reader')
const { cleanName } = require('./schema')
const { hex } = require('./ids')

// File extension for an exported attachment, from its name; `.bin` when it has
// none. Same rule as the Git backup (lib/backup/paths.js), copied because
// lib/backup must stay out of the Android (Bare) bundle.
function attachmentExt(name) {
  const m = typeof name === 'string' ? name.match(/\.([A-Za-z0-9]{1,8})$/) : null
  return m ? '.' + m[1].toLowerCase() : '.bin'
}

function textToUpdate(text) {
  const doc = new Y.Doc()
  doc.getText('md').insert(0, text)
  return b4a.toString(Y.encodeStateAsUpdate(doc), 'base64')
}

function safeFileName(name, noteId) {
  const base = cleanName(name)
  if (!base) return 'note-' + noteId.slice(0, 8)
  return base
}

function folderPathFor(folderId, byId) {
  const parts = []
  let id = folderId
  while (id) {
    const f = byId.get(id)
    if (!f) break
    parts.unshift(f.name)
    id = f.parentId || null
  }
  return parts.join('/')
}

function noteFilePath(note, byId, used) {
  const dir = folderPathFor(note.folderId, byId)
  const base = safeFileName(note.name, note.noteId)
  let rel = dir ? dir + '/' + base + '.md' : base + '.md'
  if (used.has(rel)) {
    const suffixed = dir
      ? dir + '/' + base + '-' + note.noteId.slice(0, 8) + '.md'
      : base + '-' + note.noteId.slice(0, 8) + '.md'
    rel = suffixed
  }
  used.add(rel)
  return rel
}

function stringifyFrontMatter(attrs) {
  const lines = ['---']
  for (const [k, v] of Object.entries(attrs)) {
    lines.push(k + ': ' + String(v))
  }
  lines.push('---', '')
  return lines.join('\n')
}

function parseFrontMatter(text) {
  const block = findFrontMatter(text)
  if (!block) return { attrs: {}, body: text }
  const raw = text.slice(block.start, block.close)
  const body = text.slice(block.to + 1)
  const attrs = {}
  for (const line of raw.split(/\r?\n/)) {
    const m = FRONT_MATTER_KEY_RE.exec(line)
    if (!m) continue
    const k = m[1].trim()
    let v = m[2].trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1)
    }
    attrs[k] = v
  }
  return { attrs, body }
}

// Markdown link targets that point at a stored attachment: `](attachment:<hash>`
// followed by `)` or whitespace (a link title).
const ATTACHMENT_LINK_RE = /\]\(\s*attachment:([0-9a-f]{64})(?=[\s)])/g
// Any Markdown link target: `](<target>` up to `)` or whitespace.
const LINK_TARGET_RE = /\]\(\s*([^)\s]+)(?=[\s)])/g

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf'
}

// Resolve `.` and `..` segments and turn backslashes into `/`. Returns null for
// a path that climbs above the root.
function normalizeRelPath(p) {
  const out = []
  for (const part of String(p).replace(/\\/g, '/').split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (out.length === 0) return null
      out.pop()
      continue
    }
    out.push(part)
  }
  return out.join('/')
}

async function exportSpace(core, spaceId) {
  const space = core._getSpace(spaceId)
  const view = space.view
  const meta = await reader.getMeta(view)
  const folders = await reader.listFolders(view)
  const notes = await reader.listNotes(view)

  const byId = new Map(folders.map((f) => [f.folderId, f]))
  const used = new Set()
  const files = []
  const attachmentFiles = []
  const manifestNotes = []
  const manifestAttachments = []
  const missing = []
  // hash -> exported path, or null when its bytes could not be read
  const exportedAttachments = new Map()

  async function exportAttachment(hash) {
    if (exportedAttachments.has(hash)) return exportedAttachments.get(hash)
    let att
    try {
      att = await core.attachmentGet({ spaceId, hash })
    } catch {
      att = null // unknown hash, or bytes not available on this device
    }
    if (!att || typeof att.data !== 'string') {
      exportedAttachments.set(hash, null)
      missing.push(hash)
      return null
    }
    const rel = 'attachments/' + hash + attachmentExt(att.name)
    attachmentFiles.push({ name: rel, content: att.data, encoding: 'base64' })
    manifestAttachments.push({ hash, path: rel, name: att.name, mime: att.mime, size: att.size })
    exportedAttachments.set(hash, rel)
    return rel
  }

  for (const note of notes) {
    if (note.deleted) continue
    const notePath = noteFilePath(note, byId, used)
    const full = await core.noteGet({ spaceId, noteId: note.noteId })
    let body = typeof full.body === 'string' ? full.body : ''

    const hashes = new Set()
    for (const m of body.matchAll(ATTACHMENT_LINK_RE)) hashes.add(m[1])
    if (hashes.size > 0) {
      const up = '../'.repeat(notePath.split('/').length - 1)
      const paths = new Map()
      for (const hash of hashes) paths.set(hash, await exportAttachment(hash))
      body = body.replace(ATTACHMENT_LINK_RE, (whole, hash) => {
        const rel = paths.get(hash)
        return rel ? whole.slice(0, whole.indexOf('attachment:')) + up + rel : whole
      })
    }

    const attrs = { title: note.name, noteId: note.noteId }
    const content = stringifyFrontMatter(attrs) + body
    files.push({ name: notePath, content })
    manifestNotes.push({ noteId: note.noteId, path: notePath, title: note.name })
  }

  files.push(...attachmentFiles)

  const manifest = {
    format: 'peernotes-export',
    version: 3,
    exportedAt: new Date().toISOString(),
    space: { id: spaceId, name: meta ? meta.name : '', kind: meta ? meta.kind : 'personal' },
    notes: manifestNotes,
    attachments: manifestAttachments,
    missingAttachments: missing
  }
  files.push({ name: 'peernotes-export.json', content: JSON.stringify(manifest, null, 2) })

  return { files }
}

async function exportNote(core, spaceId, noteId) {
  const note = await core.noteGet({ spaceId, noteId })
  if (note.deleted) throw new Error('Note is deleted')

  const name = safeFileName(note.name, note.noteId) + '.md'
  const attrs = { title: note.name, noteId: note.noteId }
  const content = stringifyFrontMatter(attrs) + note.body
  return { name, content }
}

async function importMarkdownFolder(core, spaceId, files) {
  const existingFolders = await core.foldersList({ spaceId })
  const byParentName = new Map()
  for (const f of existingFolders) {
    byParentName.set((f.parentId || 'root') + '\0' + f.name.toLowerCase(), f.folderId)
  }

  const pathToFolderId = new Map()
  pathToFolderId.set('', null)

  let imported = 0
  const createdFolders = []
  const skipped = []

  async function ensureFolderPath(relPath) {
    if (pathToFolderId.has(relPath)) return pathToFolderId.get(relPath)
    const parts = relPath.split('/')
    let current = ''
    let parentId = null
    for (let i = 0; i < parts.length; i++) {
      const raw = parts[i]
      const name = cleanName(raw)
      if (!name) continue
      const prev = current
      current = current ? current + '/' + name : name
      if (pathToFolderId.has(current)) {
        parentId = pathToFolderId.get(current)
        continue
      }
      const key = (parentId || 'root') + '\0' + name.toLowerCase()
      let folderId = byParentName.get(key)
      if (!folderId) {
        const created = await core.folderCreate({ spaceId, parentId, name, order: 'a0' })
        folderId = created.folderId
        createdFolders.push(folderId)
        byParentName.set(key, folderId)
      }
      parentId = folderId
      pathToFolderId.set(current, folderId)
    }
    pathToFolderId.set(relPath, parentId)
    return parentId
  }

  // Binary files (attachments) by normalized path, and the export manifest's
  // attachment names and mime types by path when it is in the list.
  const binaries = new Map()
  const manifestByPath = new Map()
  for (const file of files) {
    if (!file || typeof file.name !== 'string') continue
    if (file.encoding === 'base64' && typeof file.content === 'string') {
      const rel = normalizeRelPath(file.name)
      if (rel) binaries.set(rel, file)
    } else if (normalizeRelPath(file.name) === 'peernotes-export.json' && typeof file.content === 'string') {
      try {
        const m = JSON.parse(file.content)
        for (const a of m && Array.isArray(m.attachments) ? m.attachments : []) {
          if (a && typeof a.path === 'string') manifestByPath.set(normalizeRelPath(a.path), a)
        }
      } catch {
        // not a PeerNotes manifest: names and mime types come from file names
      }
    }
  }

  let attachments = 0
  // normalized path -> stored hash, or null when storing failed
  const stored = new Map()
  const usedBinaries = new Set()

  async function storeBinary(rel) {
    if (stored.has(rel)) return stored.get(rel)
    const file = binaries.get(rel)
    const info = manifestByPath.get(rel)
    const baseName = rel.slice(rel.lastIndexOf('/') + 1)
    const name = cleanName(info && typeof info.name === 'string' ? info.name : baseName) || baseName
    const ext = (baseName.match(/\.[A-Za-z0-9]{1,8}$/) || [''])[0].toLowerCase()
    const mime =
      info && typeof info.mime === 'string' && info.mime ? info.mime : MIME_BY_EXT[ext] || 'application/octet-stream'
    let hash
    try {
      const res = await core.attachmentPut({ spaceId, name, mime, data: file.content })
      hash = res.hash
      attachments++
    } catch {
      hash = null // invalid name or bytes: the file is reported as skipped
    }
    stored.set(rel, hash)
    return hash
  }

  async function linkAttachments(body, noteDir) {
    const targets = new Map()
    for (const m of body.matchAll(LINK_TARGET_RE)) {
      const target = m[1]
      if (
        targets.has(target) ||
        /^[a-z][a-z0-9+.-]*:/i.test(target) ||
        target.startsWith('/') ||
        target.startsWith('#')
      )
        continue
      let decoded
      try {
        decoded = decodeURI(target)
      } catch {
        decoded = target
      }
      const rel = normalizeRelPath(noteDir ? noteDir + '/' + decoded : decoded)
      if (!rel || !binaries.has(rel)) continue
      usedBinaries.add(rel)
      const hash = await storeBinary(rel)
      if (hash) targets.set(target, hash)
    }
    if (targets.size === 0) return body
    return body.replace(LINK_TARGET_RE, (whole, target) => {
      const hash = targets.get(target)
      return hash ? whole.slice(0, whole.lastIndexOf(target)) + 'attachment:' + hash : whole
    })
  }

  for (const file of files) {
    if (!file || typeof file.name !== 'string') {
      skipped.push(String(file && file.name))
      continue
    }
    if (file.encoding === 'base64') continue // reported below when no note links to it
    if (!file.name.toLowerCase().endsWith('.md')) {
      skipped.push(file.name)
      continue
    }
    const rel = file.name.replace(/\\/g, '/')
    const dirPart = path.dirname(rel)
    const baseName = path.basename(rel, '.md')

    let text = typeof file.content === 'string' ? file.content : ''
    if (!text) {
      skipped.push(file.name)
      continue
    }

    const { attrs, body } = parseFrontMatter(text)
    const noteName = attrs.title ? cleanName(attrs.title) : cleanName(baseName)
    if (!noteName) {
      skipped.push(file.name)
      continue
    }

    const noteDir = dirPart === '.' ? '' : dirPart
    const folderId = await ensureFolderPath(noteDir)
    const linked = binaries.size > 0 ? await linkAttachments(body, noteDir) : body
    const update = textToUpdate(linked)
    await core.noteCreate({ spaceId, folderId, name: noteName, order: 'a0', update })
    imported++
  }

  for (const [rel, file] of binaries) {
    if (!usedBinaries.has(rel) || stored.get(rel) === null) skipped.push(file.name)
  }

  return { imported, attachments, folders: createdFolders, skipped }
}

// The "backup key file". The identity is recovered from the 24-word
// phrase, so this holds only the Git backup key and non-secret metadata: no
// identity secret and no space encryption keys.
async function buildRecoveryKit(core) {
  const kit = { kind: 'peernotes-backup-key', version: 2, personId: core.personId }
  for (const space of core.spaces.values()) {
    const meta = await reader.getMeta(space.view)
    // the Git backup key is kept in the Personal space
    if (meta && meta.kind === 'personal') {
      const k = await reader.getSetting(space.view, 'backup.key')
      if (k && typeof k.value === 'string') kit.backupKey = k.value
    }
  }
  return kit
}

module.exports = {
  exportSpace,
  exportNote,
  importMarkdownFolder,
  buildRecoveryKit
}
