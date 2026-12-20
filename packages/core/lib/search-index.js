const Flex = require('flexsearch')
const reader = require('./reader')

const TOKENIZE = 'forward'
const SNIPPET_LENGTH = 140
const SNIPPET_WORD = /(?<![^\s(])#(?=[\p{L}\p{N}_/-]*[\p{L}_])[\p{L}\p{N}_/-]+|[\p{L}\p{N}\p{M}]+/gu

function fold(word) {
  return word
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

function matchingSnippet(body, terms) {
  let first
  let matchLine = 0
  for (const [, line] of body.matchAll(/([^\r\n]*)(?:\r\n?|\n|$)/g)) {
    matchLine++
    const found = new Set()
    const ranges = []
    for (const word of line.matchAll(SNIPPET_WORD)) {
      if (word[0].startsWith('#')) continue
      const normalized = fold(word[0])
      let matched = false
      for (const term of terms) {
        if (!normalized.startsWith(term)) continue
        found.add(term)
        matched = true
      }
      if (matched) ranges.push([word.index, word.index + word[0].length])
    }
    if (!ranges.length) continue
    const match = { line, ranges, matchLine }
    first ??= match
    if (found.size === terms.length) {
      first = match
      break
    }
  }
  if (!first) return undefined

  const { line, ranges } = first
  let start = Math.max(0, Math.min(ranges[0][0] - 40, line.length - SNIPPET_LENGTH))
  if (/[\uDC00-\uDFFF]/.test(line[start] ?? '')) start--
  let end = Math.min(start + SNIPPET_LENGTH, line.length)
  if (/[\uDC00-\uDFFF]/.test(line[end] ?? '')) end--
  const prefix = start ? '…' : ''
  return {
    text: prefix + line.slice(start, end) + (end < line.length ? '…' : ''),
    ranges: ranges
      .filter(([from]) => from < end)
      .map(([from, to]) => [from - start + prefix.length, Math.min(to, end) - start + prefix.length]),
    matchLine: first.matchLine
  }
}

// Local full-text index per space. Built from the space's
// notes (name + merged body) using FlexSearch; persisted/rebuildable is the
// app's concern (indexed data is derivable from the view). Full Unicode.

function newIndex() {
  return new Flex.Document({
    document: { id: 'id', index: ['name', 'body'] },
    tokenize: TOKENIZE,
    cache: true
  })
}

async function noteBody(view, noteId) {
  try {
    return await reader.getNoteText(view, noteId)
  } catch (err) {
    if (!err || err.code !== 'NOTE_TOO_LARGE') throw err
    return '' // over-cap note: index its name only
  }
}

function sigOf(note) {
  return JSON.stringify([note.seq, note.updatedAt, note.updatedBy, note.name])
}

class SearchIndex {
  constructor({ details = false } = {}) {
    this.index = newIndex()
    this.built = false
    this.count = 0
    this.sigs = new Map() // noteId -> record signature at index time (see refresh)
    this.details = details ? new Map() : null
  }

  // Use the same encoder and prefix matching as the indexed body field.
  static findMatchingLine(body, query) {
    const text = query.trim()
    if (!text || !body) return undefined
    const index = new Flex.Index({ tokenize: TOKENIZE })
    const lines = body.split(/\r\n?|\n/)
    for (const [i, line] of lines.entries()) index.add(i + 1, line)
    const match = index.search(text, 1)[0]
    if (match !== undefined) return match

    // A body can match with its terms on different lines.
    const bodyId = lines.length + 1
    index.add(bodyId, body)
    if (index.search(text, 1)[0] !== bodyId) return undefined
    index.remove(bodyId)
    return index.search(text, { limit: 1, suggest: true })[0]
  }

  // Rebuild the whole index from the space's view (note name + body).
  async build(view) {
    const index = newIndex()
    const sigs = new Map()
    const details = this.details ? new Map() : null
    for (const note of await reader.listNotes(view)) {
      if (note.deleted) continue
      const body = await noteBody(view, note.noteId)
      index.add({ id: note.noteId, name: note.name || '', body })
      sigs.set(note.noteId, sigOf(note))
      details?.set(note.noteId, { note, body })
    }
    this.index = index
    this.sigs = sigs
    this.details = details
    this.count = sigs.size
    this.built = true
  }

  // Re-index only the notes whose record changed since the last build/refresh
  // (every text write bumps seq/updatedAt; renames change the name), drop the rest.
  async refresh(view) {
    const seen = new Set()
    for (const note of await reader.listNotes(view)) {
      if (note.deleted) continue
      seen.add(note.noteId)
      const sig = sigOf(note)
      if (this.sigs.get(note.noteId) === sig) {
        const detail = this.details?.get(note.noteId)
        if (detail) detail.note = note
        continue
      }
      const body = await noteBody(view, note.noteId)
      this.index.remove(note.noteId)
      this.index.add({ id: note.noteId, name: note.name || '', body })
      this.sigs.set(note.noteId, sig)
      this.details?.set(note.noteId, { note, body })
    }
    for (const id of this.sigs.keys()) {
      if (seen.has(id)) continue
      this.index.remove(id)
      this.sigs.delete(id)
      this.details?.delete(id)
    }
    this.count = this.sigs.size
  }

  // Search a raw text string; returns note ids (ranked by relevance across
  // name and body, deduped).
  search(term, bodyMatches) {
    const text = String(term || '').trim()
    if (text === '') return []
    const res = this.index.search(text)
    const seen = new Set()
    const out = []
    for (const field of res) {
      for (const id of field.result) {
        if (field.field === 'body') bodyMatches?.add(id)
        if (!seen.has(id)) {
          seen.add(id)
          out.push(id)
        }
      }
    }
    return out
  }

  searchDetails(term) {
    const bodyMatches = new Set()
    const noteIds = this.search(term, bodyMatches)
    const terms = [...new Set(fold(term).match(/[\p{L}\p{N}\p{M}]+/gu) ?? [])]
    const hits = noteIds.map((id) => {
      const { note, body } = this.details.get(id)
      const { noteId, name, excerpt = '', folderId, pinned, updatedAt } = note
      const snippet = bodyMatches.has(id) && terms.length ? matchingSnippet(body, terms) : undefined
      return { noteId, name, excerpt, folderId, pinned, updatedAt, ...(snippet ? { snippet } : {}) }
    })
    return { noteIds, hits }
  }
}

module.exports = SearchIndex
