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

// FlexSearch's word splitting, so notes and queries are folded the same way.
const { encoder } = new Flex.Index({ tokenize: TOKENIZE })
const RESOLUTION = 9 // FlexSearch's default number of ranks
const RANK_SIZE = 16 // a posting is doc * RANK_SIZE + rank
const MAX_RESULTS = 100

// Finds and ranks like a FlexSearch index with the 'forward' tokenizer. That one stores every
// prefix of every word; this stores each word once and matches prefixes while searching, which
// takes a fraction of the time and memory to build. Documents are increasing numbers.
class WordIndex {
  constructor() {
    this.words = new Map() // word -> postings, in document order
  }

  add(doc, text) {
    const words = new Set(encoder.encode(text, true))
    let i = 0
    for (const word of words) {
      // Earlier words rank higher (0 is best).
      const rank = i === 0 ? 0 : words.size <= RESOLUTION ? i : Math.floor(((RESOLUTION - 1) / words.size) * i + 1)
      i++
      const postings = this.words.get(word)
      if (postings) postings.push(doc * RANK_SIZE + rank)
      else this.words.set(word, [doc * RANK_SIZE + rank])
    }
  }

  // Forget documents that are not in `docs` (a Map or Set of live documents).
  prune(docs) {
    for (const [word, postings] of this.words) {
      const kept = postings.filter((posting) => docs.has(Math.floor(posting / RANK_SIZE)))
      if (kept.length) this.words.set(word, kept)
      else this.words.delete(word)
    }
  }

  // Documents holding a word that starts with the term, grouped by their best rank.
  _ranked(term, docs) {
    const best = new Map()
    for (const [word, postings] of this.words) {
      if (!word.startsWith(term)) continue
      for (const posting of postings) {
        const doc = Math.floor(posting / RANK_SIZE)
        const rank = posting % RANK_SIZE
        if (docs.has(doc) && !(best.get(doc) <= rank)) best.set(doc, rank)
      }
    }
    const ranks = Array.from({ length: RESOLUTION + 1 }, () => [])
    for (const doc of [...best.keys()].sort((a, b) => a - b)) ranks[best.get(doc)].push(doc)
    return ranks
  }

  // Live documents that match every term, best first.
  search(text, docs) {
    const terms = [...new Set(encoder.encode(text, true))].map((term) => this._ranked(term, docs))
    const matched = new Map()
    const out = []
    for (let rank = 0; rank <= RESOLUTION; rank++) {
      for (const ranks of terms) {
        for (const doc of ranks[rank]) {
          const count = (matched.get(doc) || 0) + 1
          matched.set(doc, count)
          if (count === terms.length && out.push(doc) === MAX_RESULTS) return out
        }
      }
    }
    return out
  }
}

async function noteBody(view, noteId) {
  try {
    const text = await reader.getNoteText(view, noteId)
    return require('./ink').isInk(text) ? '' : text
  } catch (err) {
    if (!err || err.code !== 'NOTE_TOO_LARGE') throw err
    return '' // over-cap note: index its name only
  }
}

function sigOf(note) {
  return JSON.stringify([note.seq, note.updatedAt, note.updatedBy, note.name])
}

// Local full-text index of a space's notes (name + merged body). It lives in memory
// and is derived from the view. Full Unicode.
class SearchIndex {
  constructor({ details = false } = {}) {
    this.names = new WordIndex()
    this.bodies = new WordIndex()
    this.docs = new Map() // document number -> noteId
    this.entries = new Map() // noteId -> { doc, sig }: its document and record signature (see refresh)
    this.nextDoc = 0
    this.pruned = 0 // document numbers already cleaned out of the word lists
    this.built = false
    this.count = 0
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
    const next = new SearchIndex({ details: this.details !== null })
    await next.refresh(view)
    Object.assign(this, next, { built: true })
  }

  // Re-index only the notes whose record changed since the last build/refresh
  // (every text write bumps seq/updatedAt; renames change the name), drop the rest.
  async refresh(view) {
    const seen = new Set()
    for (const note of await reader.listNotes(view)) {
      if (note.deleted) continue
      seen.add(note.noteId)
      const sig = sigOf(note)
      if (this.entries.get(note.noteId)?.sig === sig) {
        const detail = this.details?.get(note.noteId)
        if (detail) detail.note = note
        continue
      }
      const body = await noteBody(view, note.noteId)
      this._remove(note.noteId)
      const doc = this.nextDoc++
      this.names.add(doc, note.name || '')
      this.bodies.add(doc, body)
      this.docs.set(doc, note.noteId)
      this.entries.set(note.noteId, { doc, sig })
      this.details?.set(note.noteId, { note, body })
    }
    for (const id of this.entries.keys()) if (!seen.has(id)) this._remove(id)
    // Replaced documents stay in the word lists until they outnumber the live ones.
    if (this.nextDoc - this.pruned > 2 * this.docs.size) {
      this.names.prune(this.docs)
      this.bodies.prune(this.docs)
      this.pruned = this.nextDoc - this.docs.size
    }
    this.count = this.entries.size
  }

  _remove(noteId) {
    const entry = this.entries.get(noteId)
    if (!entry) return
    this.docs.delete(entry.doc)
    this.entries.delete(noteId)
    this.details?.delete(noteId)
  }

  // Search a raw text string; returns note ids (ranked by relevance across
  // name and body, deduped).
  search(term, bodyMatches) {
    const text = String(term || '').trim()
    if (text === '') return []
    const out = new Set(this.names.search(text, this.docs))
    for (const doc of this.bodies.search(text, this.docs)) {
      bodyMatches?.add(this.docs.get(doc))
      out.add(doc)
    }
    return Array.from(out, (doc) => this.docs.get(doc))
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

SearchIndex.WordIndex = WordIndex

module.exports = SearchIndex
