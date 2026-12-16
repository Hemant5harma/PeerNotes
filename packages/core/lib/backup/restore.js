'use strict'

// Restore from a Git backup. preview(): clone, verify key, decrypt manifest.
// restore(): import into new spaces or merge into existing ones. The repo is untrusted
// input: every path comes from the manifest and is checked before it is read, symlinks
// are refused, and manifest values go through the normal event validation on write.

const fs = require('fs')
const path = require('path')
const b4a = require('b4a')
const hcrypto = require('hypercore-crypto')
const reader = require('../reader')
const { newId, hex } = require('../ids')
const { PeerNotesError } = require('../errors')
const bcrypto = require('./crypto')
const { createGit } = require('./git')
const { isSafeRelPath } = require('./paths')
const { restoreNoteText } = require('./markdown')
const { parseManifest, exportableSettings, sha256Hex } = require('./manifest')
const { getBackupKey, parseKeyHex } = require('./key')

const MAX_FILE = 200 * 1024 * 1024

function bad(msg) {
  return new PeerNotesError('INVALID_INPUT', msg)
}

// Read a file from the cloned repo, refusing symlinks and anything outside the clone.
function readRepoFile(root, rel) {
  if (!isSafeRelPath(rel)) throw bad('Backup contains an invalid path')
  const full = path.join(root, rel)
  const resolvedRoot = fs.realpathSync(root)
  let st
  try {
    st = fs.lstatSync(full)
  } catch {
    return null
  }
  if (!st.isFile() || st.isSymbolicLink()) throw bad('Backup contains an unsupported file')
  if (st.size > MAX_FILE) throw bad('Backup file is too large')
  const real = fs.realpathSync(full)
  if (real !== resolvedRoot && !real.startsWith(resolvedRoot + path.sep)) throw bad('Backup contains an invalid path')
  return fs.readFileSync(full)
}

// One repository can be written several ways (case, trailing slash, .git suffix).
function sameRepo(a, b) {
  const norm = (u) =>
    String(u || '')
      .trim()
      .replace(/[\\/]+$/, '')
      .replace(/\.git$/i, '')
      .toLowerCase()
  return norm(a) === norm(b)
}

async function preview(mgr, p) {
  const authKind = p.authKind || 'token'
  if (authKind !== 'token' && authKind !== 'ssh') throw bad('authKind is invalid')
  const token = p.token || mgr.token
  if (authKind === 'token' && !token) throw bad('token is required')
  if (typeof p.repoUrl !== 'string' || !p.repoUrl) throw bad('repoUrl is invalid')

  const restoreId = newId()
  const dir = path.join(mgr.baseDir, 'restore-' + restoreId)
  const git = (mgr.opts.gitFactory || createGit)({
    dir,
    url: p.repoUrl,
    branch: p.branch || null,
    auth: authKind === 'token' ? { kind: 'token', token } : { kind: 'ssh' },
    gitBin: mgr.opts.gitBin
  })
  const cleanup = () => {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // A failed cleanup can leave restored data in the clone.
    }
  }
  try {
    try {
      await git.clone({ depth: 1 })
    } catch (e) {
      throw new PeerNotesError('INVALID_INPUT', e && e.message ? e.message : 'Could not clone the repository')
    }
    const bjRaw = readRepoFile(dir, '.peernotes/backup.json')
    if (!bjRaw) throw bad('This repository is not a PeerNotes backup')
    let bj
    try {
      bj = JSON.parse(bjRaw.toString('utf8'))
    } catch {
      throw bad('This repository is not a PeerNotes backup')
    }
    if (!bj || bj.format !== 'peernotes-git-backup' || (bj.mode !== 'encrypted' && bj.mode !== 'readable'))
      throw bad('This repository is not a PeerNotes backup')
    if (bj.version > 1) throw bad('Backup was made by a newer PeerNotes version')
    // backup.json is not authenticated: a host could swap an encrypted backup for a
    // readable one it wrote itself. Refuse that unless the caller explicitly allows it.
    if (bj.mode === 'readable' && p.allowReadable !== true) {
      const config = await mgr.getConfig()
      const expectsEncrypted = config && sameRepo(config.repoUrl, p.repoUrl) && config.mode === 'encrypted'
      // a key typed for this restore also means the user expects an encrypted backup
      if (expectsEncrypted || p.backupKey)
        throw bad(
          'This backup is not encrypted, but an encrypted one was expected here. The Git host may have replaced it.'
        )
    }

    let key = null
    let manifestText
    if (bj.mode === 'encrypted') {
      key = p.backupKey ? parseKeyHex(p.backupKey) : await getBackupKey(mgr.core)
      if (!key) throw new PeerNotesError('INVALID_INPUT', 'The backup key is required')
      if (!bj.keyCheck || !bcrypto.verifyKeyCheck(key, bj.keyCheck))
        throw new PeerNotesError('INVALID_INPUT', 'The backup key does not match this backup')
      const enc = readRepoFile(dir, '.peernotes/manifest.json.enc')
      if (!enc) throw bad('Backup manifest is missing')
      try {
        manifestText = b4a.toString(bcrypto.decrypt(key, enc))
      } catch {
        throw bad('Backup manifest could not be decrypted')
      }
    } else {
      const raw = readRepoFile(dir, '.peernotes/manifest.json')
      if (!raw) throw bad('Backup manifest is missing')
      manifestText = raw.toString('utf8')
    }
    let manifest
    try {
      manifest = parseManifest(manifestText)
    } catch (e) {
      throw bad(e.message)
    }

    mgr.restores.set(restoreId, { dir, manifest, key, mode: bj.mode, at: Date.now() })
    // keep at most a few pending previews
    for (const [id, r] of mgr.restores) {
      if (id !== restoreId && Date.now() - r.at > 60 * 60 * 1000) {
        try {
          fs.rmSync(r.dir, { recursive: true, force: true })
        } catch {
          // Expired preview data may remain on disk after tracking is removed.
        }
        mgr.restores.delete(id)
      }
    }
    return {
      restoreId,
      mode: bj.mode,
      hideNames: !!bj.hideNames,
      createdAt: bj.createdAt || null,
      lastBackupAt: manifest.backupAt || null,
      backupDeviceLabel: bj.backupDeviceLabel || null,
      spaces: manifest.spaces.map((s) => ({
        id: s.id,
        name: s.name,
        kind: s.kind,
        notes: s.notes.length,
        folders: s.folders.length,
        attachments: s.attachments.filter((a) => !a.skipped).length,
        skippedAttachments: s.attachments.filter((a) => a.skipped).length
      })),
      hasSettings: Object.keys(manifest.settings || {}).length > 0,
      themes: (manifest.themes || []).length,
      snippets: (manifest.snippets || []).length
    }
  } catch (err) {
    cleanup()
    throw err
  }
}

function sortFoldersTopo(folders) {
  const byId = new Map(folders.map((f) => [f.id, f]))
  const out = []
  const seen = new Set()
  const visit = (f, depth) => {
    if (seen.has(f.id) || depth > 200) return
    if (f.parentId && byId.has(f.parentId)) visit(byId.get(f.parentId), depth + 1)
    seen.add(f.id)
    out.push(f)
  }
  for (const f of folders) visit(f, 0)
  return out
}

function safeName(s) {
  return typeof s === 'string' && s.length ? s : 'Untitled'
}

async function restoreSpace(mgr, rs, ms, target, report) {
  const core = mgr.core
  const spaceId = target.spaceId
  const space = core._getSpace(spaceId)
  const merge = target.merge

  // ---- folders (IDs preserved) ----
  const existingFolders = merge ? await core.foldersList({ spaceId }) : []
  const liveFolderIds = new Set(existingFolders.filter((f) => !f.deleted).map((f) => f.folderId))
  const folderMap = new Map() // manifest folderId -> target folderId
  for (const f of sortFoldersTopo(ms.folders)) {
    try {
      if (liveFolderIds.has(f.id)) {
        folderMap.set(f.id, f.id)
        continue
      }
      const clash = existingFolders.some((x) => x.folderId === f.id) // exists but deleted
      const folderId = clash ? newId() : f.id
      const parentId = f.parentId ? folderMap.get(f.parentId) || null : null
      await core.folderCreate({ spaceId, folderId, parentId, name: safeName(f.name), order: f.order || 'a0' })
      const upd = {}
      for (const k of ['color', 'icon', 'sort', 'view']) if (f[k]) upd[k] = f[k]
      if (Object.keys(upd).length) await core.folderUpdate({ spaceId, folderId, ...upd })
      folderMap.set(f.id, folderId)
      report.folders++
    } catch {
      report.failed.push({ kind: 'folder', id: f.id })
    }
  }

  // ---- notes ----
  const existingNotes = merge ? new Map((await reader.listNotes(space.view)).map((n) => [n.noteId, n])) : new Map()
  for (const n of ms.notes) {
    try {
      const raw = readRepoFile(rs.dir, n.file)
      if (!raw) {
        report.failed.push({ kind: 'note', id: n.id })
        continue
      }
      const plain = rs.mode === 'encrypted' ? bcrypto.decrypt(rs.key, raw) : raw
      if (n.sha256 && sha256Hex(plain) !== n.sha256) {
        report.failed.push({ kind: 'note', id: n.id, reason: 'checksum' })
        continue
      }
      const { text } = restoreNoteText(b4a.toString(plain))
      const folderId = folderMap.get(n.folderId)
      if (!folderId) {
        report.failed.push({ kind: 'note', id: n.id, reason: 'folder' })
        continue
      }
      const existing = existingNotes.get(n.id)
      if (existing) {
        if (existing.deleted) {
          await core.noteRestore({ spaceId, noteId: n.id })
          report.restored++
        }
        const cur = await core.noteGet({ spaceId, noteId: n.id })
        if (cur.body === text) {
          if (!existing.deleted) report.unchanged++
          continue
        }
        const backupUpdated = Date.parse(n.updated) || 0
        if ((existing.updatedAt || 0) <= backupUpdated) {
          await core.noteUpdateText({ spaceId, noteId: n.id, text })
          report.updated++
        } else {
          // the note changed here after the backup: keep both
          await core.noteCreateText({
            spaceId,
            folderId: existing.folderId,
            name: safeName(n.name) + ' (from backup)',
            order: n.order || 'a0',
            text
          })
          report.conflicts++
        }
        continue
      }
      await space.write('note.create', { noteId: n.id, folderId, name: safeName(n.name), order: n.order || 'a0' })
      await core.noteUpdate({ spaceId, noteId: n.id, update: core._textToUpdate(text) })
      const meta = {}
      if (n.pinned) meta.pinned = true
      if (n.favorite) meta.favorite = true
      if (n.color) meta.color = n.color
      if (n.icon) meta.icon = n.icon
      if (Object.keys(meta).length) await space.write('note.meta', { noteId: n.id, ...meta })
      report.notes++
    } catch {
      report.failed.push({ kind: 'note', id: n.id })
    }
  }

  // ---- attachments ----
  for (const a of ms.attachments) {
    if (a.skipped) {
      report.skipped.push({ kind: 'attachment', hash: a.hash, reason: 'too-large' })
      continue
    }
    try {
      const raw = readRepoFile(rs.dir, a.file)
      if (!raw) {
        report.failed.push({ kind: 'attachment', hash: a.hash })
        continue
      }
      const bytes = rs.mode === 'encrypted' ? bcrypto.decrypt(rs.key, raw) : raw
      // a.hash is the attachment id: the hash of the stored bytes, as attachmentPut computes it
      if (hex(hcrypto.hash(bytes)) !== a.hash) {
        report.failed.push({ kind: 'attachment', hash: a.hash, reason: 'checksum' })
        continue
      }
      const res = await core.attachmentPut({
        spaceId,
        name: safeName(a.name),
        mime: a.mime || 'application/octet-stream',
        data: b4a.toString(bytes, 'base64'),
        stored: a.stored || 'raw',
        width: a.width ?? null,
        height: a.height ?? null,
        duration: a.duration ?? null
      })
      if (res.alreadyStored) report.attachmentsExisting++
      else report.attachments++
    } catch {
      report.failed.push({ kind: 'attachment', hash: a.hash })
    }
  }
}

async function restore(mgr, p) {
  const rs = mgr.restores.get(p.restoreId)
  if (!rs) throw new PeerNotesError('NOT_FOUND', 'Restore session not found. Preview the backup first.')
  const strategy = p.strategy || 'new'
  if (strategy !== 'new' && strategy !== 'merge') throw bad('strategy is invalid')
  const core = mgr.core
  const wanted = new Set(
    Array.isArray(p.spaceIds) && p.spaceIds.length ? p.spaceIds : rs.manifest.spaces.map((s) => s.id)
  )
  const mapping = p.mapping && typeof p.mapping === 'object' ? p.mapping : {}
  const known = await core.listSpaces()

  const report = {
    spaces: [],
    notes: 0,
    folders: 0,
    attachments: 0,
    attachmentsExisting: 0,
    smartFolders: 0,
    updated: 0,
    unchanged: 0,
    restored: 0,
    conflicts: 0,
    skipped: [],
    failed: [],
    warnings: []
  }
  try {
    for (const ms of rs.manifest.spaces) {
      if (!wanted.has(ms.id)) continue
      let target
      if (strategy === 'merge') {
        const sid = mapping[ms.id] || (known.find((s) => s.spaceId === ms.id) || {}).spaceId
        const ks = known.find((s) => s.spaceId === sid)
        if (!ks) {
          report.failed.push({ kind: 'space', id: ms.id, reason: 'no-target' })
          continue
        }
        if (!ks.writable) {
          report.failed.push({ kind: 'space', id: ms.id, reason: 'not-writable' })
          continue
        }
        target = { spaceId: sid, merge: true }
      } else {
        const created = await core.createSharedSpace(safeName(ms.name) + ' (restored)')
        target = { spaceId: created.id, merge: false }
      }
      await restoreSpace(mgr, rs, ms, target, report)
      report.spaces.push({ sourceId: ms.id, targetId: target.spaceId, merge: target.merge })
    }

    // Smart folders live only in the Personal space: restore them there.
    const personal = known.find((s) => s.kind === 'personal')
    if (personal) {
      const space = core._getSpace(personal.spaceId)
      for (const ms of rs.manifest.spaces) {
        if (ms.kind !== 'personal' || !wanted.has(ms.id)) continue
        for (const sm of ms.smartFolders || []) {
          try {
            await space.write('smart.put', {
              smartId: sm.id,
              name: sm.name,
              query: sm.query,
              icon: sm.icon || null,
              order: sm.order || 'a0'
            })
            report.smartFolders++
          } catch {
            report.failed.push({ kind: 'smart', id: sm.id })
          }
        }
      }
      // opt-in extras: never overwrite backup.* / identity.* settings
      if (p.includeSettings) {
        const safe = exportableSettings(
          Object.entries(rs.manifest.settings || {}).map(([key, value]) => ({ key, value }))
        )
        for (const [key, value] of Object.entries(safe)) {
          try {
            await core.settingPut({ spaceId: personal.spaceId, key, value })
            report.settings = (report.settings || 0) + 1
          } catch {
            report.failed.push({ kind: 'setting', id: key })
          }
        }
      }
      if (p.includeThemes) {
        for (const t of rs.manifest.themes || []) {
          try {
            const { id, ...theme } = t
            await space.write('theme.put', { themeId: id, theme })
            report.themes = (report.themes || 0) + 1
          } catch {
            report.failed.push({ kind: 'theme', id: t && t.id })
          }
        }
        for (const s of rs.manifest.snippets || []) {
          try {
            await space.write('snippet.put', { snippetId: s.id, name: s.name, css: s.css, enabled: !!s.enabled })
            report.snippets = (report.snippets || 0) + 1
          } catch {
            report.failed.push({ kind: 'snippet', id: s && s.id })
          }
        }
      }
    }
  } finally {
    try {
      fs.rmSync(rs.dir, { recursive: true, force: true })
    } catch {
      // Restore data may remain in the clone after tracking is removed.
    }
    mgr.restores.delete(p.restoreId)
  }
  return report
}

module.exports = { preview, restore, readRepoFile }
