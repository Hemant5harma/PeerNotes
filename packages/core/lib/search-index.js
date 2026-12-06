const Flex = require('flexsearch')
const reader = require('./reader')

const TOKENIZE = 'forward'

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
  constructor() {
    this.index = newIndex()
    this.built = false
    this.count = 0
    this.sigs = new Map() // noteId -> record signature at index time (see refresh)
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
    for (const note of await reader.listNotes(view)) {
      if (note.deleted) continue
      index.add({ id: note.noteId, name: note.name || '', body: await noteBody(view, note.noteId) })
      sigs.set(note.noteId, sigOf(note))
    }
    this.index = index
    this.sigs = sigs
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
      if (this.sigs.get(note.noteId) === sig) continue
      const body = await noteBody(view, note.noteId)
      this.index.remove(note.noteId)
      this.index.add({ id: note.noteId, name: note.name || '', body })
      this.sigs.set(note.noteId, sig)
    }
    for (const id of this.sigs.keys()) {
      if (seen.has(id)) continue
      this.index.remove(id)
      this.sigs.delete(id)
    }
    this.count = this.sigs.size
  }

  // Search a raw text string; returns note ids (ranked by relevance across
  // name and body, deduped).
  search(term) {
    const text = String(term || '').trim()
    if (text === '') return []
    const res = this.index.search(text)
    const seen = new Set()
    const out = []
    for (const field of res) {
      for (const id of field.result) {
        if (!seen.has(id)) {
          seen.add(id)
          out.push(id)
        }
      }
    }
    return out
  }
}

module.exports = SearchIndex
