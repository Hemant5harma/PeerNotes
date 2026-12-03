'use strict'

// Manifest builder + secret guard. Pure functions.

const crypto = require('crypto')

const MANIFEST_FORMAT = 'peernotes-manifest'
const MANIFEST_VERSION = 1

// Object keys that must never appear anywhere in a manifest.
const SECRET_KEY_RE =
  /secret|token|password|passphrase|private|encryptionkey|backupkey|apikey|credential|invite|(^|_)key$|^key(s)?$/i
// Setting keys that are never exported (device identity, backup config/secrets).
const SETTING_DENY_RE = /(^|\.)(secretKey|key|token|password|secret)$|^identity\.|^backup\./i

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex')
}

function exportableSettings(settings) {
  const out = {}
  for (const s of settings || []) {
    if (!s || typeof s.key !== 'string' || SETTING_DENY_RE.test(s.key)) continue
    // anything that even looks like a secret is dropped rather than exported
    try {
      assertNoSecrets({ [s.key]: s.value })
    } catch {
      continue
    }
    out[s.key] = s.value
  }
  return out
}

// Throws if any key in the tree looks like a secret. Used on every manifest before it is written.
function assertNoSecrets(obj, where = 'manifest') {
  const seen = new Set()
  const visit = (v, pathStr) => {
    if (v === null || typeof v !== 'object') return
    if (seen.has(v)) return
    seen.add(v)
    if (Array.isArray(v)) {
      v.forEach((x, i) => visit(x, pathStr + '[' + i + ']'))
      return
    }
    for (const [k, x] of Object.entries(v)) {
      if (SECRET_KEY_RE.test(k)) throw new Error(where + ' contains a secret-looking field')
      visit(x, pathStr + '.' + k)
    }
  }
  visit(obj, '')
}

// snapshot: { spaces: [{ id, name, kind, folders, notes, attachments, smartFolders }], settings, themes, snippets }
// (entries already carry their repo paths). Returns the manifest object.
function buildManifest(snapshot, { app, backupAt }) {
  const manifest = {
    format: MANIFEST_FORMAT,
    version: MANIFEST_VERSION,
    backupAt,
    app,
    spaces: snapshot.spaces.map((s) => ({
      id: s.id,
      name: s.name,
      kind: s.kind,
      folders: s.folders,
      notes: s.notes,
      attachments: s.attachments,
      smartFolders: s.smartFolders || [],
      templatesFolderId: s.templatesFolderId || null,
      dailyFolderId: s.dailyFolderId || null
    })),
    settings: exportableSettings(snapshot.settings),
    themes: snapshot.themes || [],
    snippets: snapshot.snippets || []
  }
  assertNoSecrets(manifest)
  return manifest
}

// Hash of a manifest ignoring `backupAt`, so a time-only difference does not cause a commit.
function manifestContentHash(manifest) {
  const copy = { ...manifest, backupAt: null }
  return sha256Hex(JSON.stringify(copy))
}

function parseManifest(text) {
  let m
  try {
    m = JSON.parse(text)
  } catch {
    throw new Error('Manifest is not valid JSON')
  }
  if (!m || m.format !== MANIFEST_FORMAT || typeof m.version !== 'number' || !Array.isArray(m.spaces)) {
    throw new Error('Not a PeerNotes manifest')
  }
  if (m.version > MANIFEST_VERSION) throw new Error('Backup was made by a newer PeerNotes version')
  return m
}

module.exports = {
  MANIFEST_FORMAT,
  MANIFEST_VERSION,
  sha256Hex,
  exportableSettings,
  assertNoSecrets,
  buildManifest,
  manifestContentHash,
  parseManifest
}
