const Flex = require('flexsearch')
const reader = require('./reader')

// Local full-text index per space. Built from the space's
// notes (name + merged body) using FlexSearch; persisted/rebuildable is the
// app's concern (indexed data is derivable from the view). Full Unicode.

function newIndex() {
  return new Flex.Document({
    document: { id: 'id', index: ['name', 'body'] },
    tokenize: 'forward',
    cache: true
  })
}

class SearchIndex {
  constructor() {
    this.index = newIndex()
    this.built = false
    this.count = 0
  }

  // Rebuild the whole index from the space's view (note name + body).
  async build(view) {
    const index = newIndex()
    let count = 0
    for (const note of await reader.listNotes(view)) {
      if (note.deleted) continue
      let body = ''
      try {
        body = await reader.getNoteText(view, note.noteId)
      } catch (err) {
        if (!err || err.code !== 'NOTE_TOO_LARGE') throw err
        // over-cap note: index its name only
      }
      index.add({ id: note.noteId, name: note.name || '', body })
      count++
    }
    this.index = index
    this.count = count
    this.built = true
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
