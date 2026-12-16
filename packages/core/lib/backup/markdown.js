'use strict'

const { findFrontMatter } = require('../front-matter.mjs')

// Note file content with merged front-matter.
// Pure functions. The transformation is exactly reversible:
//   restoreNoteText(toBackupMarkdown(note)) === note.body
// PeerNotes keys are `peernotes_*`; `created`, `updated`, `pinned`, `favorite` are
// added only when the note's own front-matter lacks them, and `peernotes_injected`
// lists which ones were added so restore removes exactly those. A note's own
// `peernotes_*`-looking keys are left alone (only peernotes_id/_injected/_fm are ours).

// the only keys this module ever writes besides the injected created/updated/pinned/favorite
const OWN_KEYS = new Set(['peernotes_id', 'peernotes_injected', 'peernotes_fm'])
const FM_RE = /^---(\r?\n)([\s\S]*?)\r?\n---(\r?\n|$)/

function isoOf(ts) {
  const n = typeof ts === 'number' ? ts : Date.parse(ts)
  return Number.isFinite(n) ? new Date(n).toISOString().replace(/\.\d{3}Z$/, 'Z') : ''
}

function keyOf(line) {
  const m = line.match(/^([A-Za-z0-9_\-.]+)\s*:/)
  return m ? m[1] : null
}

// note: { noteId, createdAt, updatedAt, pinned, favorite, body }
function toBackupMarkdown(note) {
  const body = typeof note.body === 'string' ? note.body : ''
  const block = findFrontMatter(body)
  const match = block && body.match(FM_RE)
  // Only merge delimiters the backup format can reconstruct byte for byte.
  const m = match && match[0].length === Math.min(block.to + 1, body.length) ? match : null
  const eol = m ? m[1] : '\n'
  const userLines = m ? m[2].split(/\r?\n/) : []
  const userKeys = new Set(userLines.map(keyOf).filter(Boolean))
  const rest = m ? body.slice(m[0].length) : body
  const closing = m ? m[3] : eol

  const ours = ['peernotes_id: ' + note.noteId]
  const injected = []
  const add = (k, v) => {
    if (userKeys.has(k)) return
    ours.push(k + ': ' + v)
    injected.push(k)
  }
  const created = isoOf(note.createdAt)
  const updated = isoOf(note.updatedAt)
  if (created) add('created', created)
  if (updated) add('updated', updated)
  if (note.pinned) add('pinned', 'true')
  if (note.favorite) add('favorite', 'true')
  if (injected.length) ours.push('peernotes_injected: ' + injected.join(' '))
  if (!m) ours.push('peernotes_fm: none')
  if (m && closing === '') ours.push('peernotes_fm: eof')

  const lines = m ? ours.concat(userLines) : ours
  return '---' + eol + lines.join(eol) + eol + '---' + (m ? closing : eol) + rest
}

// Parse a backup file. Returns { peernotesId, attrs (peernotes_* values), userLines, body, hasOurs }.
function parseBackupMarkdown(text) {
  const m = typeof text === 'string' ? text.match(FM_RE) : null
  if (!m) return { hasOurs: false, text }
  // Older PeerNotes backups could merge non-YAML lines after the leading ID.
  const block = findFrontMatter(text)
  if ((!block || Math.min(block.to + 1, text.length) !== m[0].length) && !m[2].startsWith('peernotes_id: ')) {
    return { hasOurs: false, text }
  }
  const eol = m[1]
  const lines = m[2].split(/\r?\n/)
  const attrs = {}
  for (const line of lines) {
    const k = keyOf(line)
    if (k && OWN_KEYS.has(k)) attrs[k] = line.slice(line.indexOf(':') + 1).trim()
  }
  return {
    hasOurs: attrs.peernotes_id !== undefined,
    attrs,
    lines,
    eol,
    closing: m[3],
    rest: text.slice(m[0].length),
    text
  }
}

// Reverse of toBackupMarkdown. Returns { text, noteId|null }.
function restoreNoteText(fileText) {
  const p = parseBackupMarkdown(fileText)
  if (!p.hasOurs) return { text: fileText, noteId: null }
  const injected = new Set((p.attrs.peernotes_injected || '').split(' ').filter(Boolean))
  const kept = []
  for (const line of p.lines) {
    const k = keyOf(line)
    if (k && (OWN_KEYS.has(k) || injected.has(k))) continue
    kept.push(line)
  }
  const noteId = p.attrs.peernotes_id
  if (p.attrs.peernotes_fm === 'none') return { text: p.rest, noteId }
  const closing = p.attrs.peernotes_fm === 'eof' ? '' : p.closing
  return { text: '---' + p.eol + kept.join(p.eol) + p.eol + '---' + closing + p.rest, noteId }
}

module.exports = { toBackupMarkdown, restoreNoteText, parseBackupMarkdown, isoOf }
