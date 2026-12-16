// Safe writing of exported notes to a folder the user chose (Settings -> Your
// data -> Export as Markdown). Pure Node, no Electron imports, so it is unit
// tested (apps/desktop/test/export-utils.test.mjs).
//
// The file names come from the note engine (note and folder names the user,
// or someone they share a space with, typed). They are untrusted: no `..`, no
// absolute paths or drive letters, no characters or names Windows rejects.

const fs = require('fs')
const path = require('path')

const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i
const MAX_SEGMENT = 120

function sanitizeSegment(segment) {
  let s = String(segment).normalize('NFC')
  // Control characters and the characters Windows forbids in file names.
  // eslint-disable-next-line no-control-regex -- Strip control characters from exported filenames.
  s = s.replace(/[\u0000-\u001f\u007f<>:"|?*\\/]/g, '_')
  // Windows silently strips trailing dots and spaces; leading spaces are trouble too.
  s = s.replace(/^\s+/, '').replace(/[. ]+$/, '')
  if (s === '' || s === '.' || s === '..') return ''
  // Reserved device names are reserved with or without an extension (CON.md).
  if (RESERVED.test(s.split('.')[0].trim())) s = '_' + s
  if (s.length > MAX_SEGMENT) {
    const ext = path.extname(s)
    s = s.slice(0, MAX_SEGMENT - ext.length) + ext
  }
  return s
}

/**
 * Turn an engine file name ("Work/Plans/Q3.md") into a safe relative path made
 * of safe segments joined with "/". Returns '' when nothing usable is left.
 */
function sanitizeExportPath(name) {
  const parts = String(name).split(/[\\/]+/)
  const out = []
  for (const part of parts) {
    const seg = sanitizeSegment(part)
    if (seg !== '') out.push(seg)
  }
  return out.join('/')
}

function uniqueName(rel, taken) {
  if (!taken.has(rel.toLowerCase())) return rel
  const ext = path.posix.extname(rel)
  const stem = rel.slice(0, rel.length - ext.length)
  for (let n = 2; n < 10000; n++) {
    const candidate = `${stem} (${n})${ext}`
    if (!taken.has(candidate.toLowerCase())) return candidate
  }
  throw new Error('Too many files with the same name')
}

/**
 * Sanitize and de-duplicate (case-insensitively) a list of { name, content, encoding? }.
 * Entries with encoding 'base64' (attachments) carry their bytes as base64.
 */
function planExport(files) {
  const taken = new Set()
  const plan = []
  for (const file of files) {
    if (!file || typeof file.name !== 'string' || typeof file.content !== 'string') continue
    let rel = sanitizeExportPath(file.name)
    if (rel === '') continue
    rel = uniqueName(rel, taken)
    taken.add(rel.toLowerCase())
    plan.push({ rel, content: file.content, encoding: file.encoding === 'base64' ? 'base64' : 'utf8' })
  }
  return plan
}

/**
 * Write the files under `root` without ever overwriting an existing file or
 * leaving `root`. Returns { written, notes, folder } where `notes` counts .md files.
 */
function writeExport(root, files) {
  const base = path.resolve(root)
  const plan = planExport(files)
  let written = 0
  let notes = 0
  for (const { rel, content, encoding } of plan) {
    const data = encoding === 'base64' ? Buffer.from(content, 'base64') : content
    let target = rel
    for (let attempt = 0; ; attempt++) {
      const full = path.resolve(base, ...target.split('/'))
      if (full !== base && !full.startsWith(base + path.sep))
        throw new Error('Refusing to write outside the chosen folder')
      fs.mkdirSync(path.dirname(full), { recursive: true })
      try {
        fs.writeFileSync(full, data, { encoding: encoding === 'base64' ? undefined : 'utf8', flag: 'wx' })
        break
      } catch (err) {
        if (err && err.code === 'EEXIST' && attempt < 1000) {
          const ext = path.posix.extname(rel)
          target = `${rel.slice(0, rel.length - ext.length)} (${attempt + 2})${ext}`
          continue
        }
        throw err
      }
    }
    written++
    if (rel.toLowerCase().endsWith('.md')) notes++
  }
  return { written, notes, folder: base }
}

module.exports = { sanitizeSegment, sanitizeExportPath, planExport, writeExport }
